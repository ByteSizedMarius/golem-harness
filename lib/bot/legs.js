'use strict'

const { Movements, goals } = require('mineflayer-pathfinder')
const { AsyncLocalStorage } = require('async_hooks')
const { Vec3 } = require('vec3')
const { standCell, resolveTarget, crumbCentre, arrivedAt, walkAttempt, routeDeadline, guardWork, GoalPickup, pickupCovers, overPickup, pickupStep } = require('../walk')
const { summarizePlan, planRisk, inCreeperZone, zoneCrossed, closesOnFuse } = require('../plan')
const { isDoor, doorStep, panelAcross, doorCrossing, partnerLeaf, PLATE_WAIT_TICKS } = require('../doors')
const { noJumpReason, passedNodes, step: nodeStep, SPRINT_FLOOR, sprintAllowed, gapAhead } = require('../sprint')
const { legLedger, takenText } = require('../leg-ledger')
const { BUNKER_WALK } = require('./lane')
const { entityInCell } = require('../shelter')
const { sameVein } = require('../wake')
const { LEGACY_1710 } = require('./config')
const { LEGACY_DOOR_TOGGLE_MS, LEGACY_DIG_CONFIRM_MS } = require('./legacy-1710')
const { digBusy, soleClaim } = require('./dig-lock')

let bot, shared, seenNow, ck, knownCell, shapeNear, snowFloor, yieldJob, floodPassable, airFlood, emitEvent, bodyTouches, reflexes, waypoints, playerEntity, playerCrumbs, entityPerceptible, nametagVisible, nearestVisible, findVisible, resolveBlockIds, blockRefusal, cellKnown, round, compass, bunker, gridWalk, lineCell, oreIds, holdCollectTool, digToolFor, nearHostiles, safeFood, eatFood, jobs, pouring, litFuse, fuseRefusal, seenWorld

const navPlaced = []   // blocks the pathfinder placed as scaffolding, awaiting /tidy cleanup

// ---- collectBlock cage (07-20): mineflayer-collectblock's collect() installs ITS OWN default
// Movements (canDig=true, dontCreateFlow=false!) into the shared pathfinder and NEVER restores
// ours — every /mine, /tidy, and table-reclaim silently swapped my legs for wall-eating legs,
// and every walk afterward could carve through builds (the house-hole culprit — found because
// the helmsman kept finding fresh holes). Its target gate needs canDig=true (safeToBreak
// hard-returns false otherwise), so it can't just wear the considerate profile: hand it
// disposable legs that may break ONLY the target's block type (+ leaves, for canopy
// approaches), and ALWAYS give the pathfinder back the legs it was wearing before.
// A second collect throws busy, or with wait queues behind the running one until it ends or stopCollect refuses it.
// exclude is an exclusionAreasBreak entry for the cage.
// A drop walk that ends in no path, no plan in time or out of reach returns { unreached: <the drop entity> }.
async function collectSafely (block, what, { wait = false, silk = false, exclude = null } = {}) {
  digBusy()
  const stops = collectLock.stops
  const stopped = () => Object.assign(new Error('stopped'), { reason: 'stopped' })
  while (collectLock.done) {
    if (!wait) throw collectBusy()
    await collectLock.done
    if (collectLock.stops !== stops) throw stopped()
  }
  const prev = bot.pathfinder.movements   // considerate normally; forestry mid-/gather
  const cage = knownMoves(new Movements(bot))
  cage.canDig = true
  cage.maxDropDown = 4   // the feet drop at most 3 blocks
  cage.liquidCost = 15
  cage.allow1by1towers = false
  cage.allowParkour = true
  cage.scafoldingBlocks = []
  const cant = new Set()
  for (const blk of shared.mcData.blocksArray) {
    if (blk.id === block.type) continue
    if (/_leaves$/.test(blk.name)) continue
    cant.add(blk.id)
  }
  cage.blocksCantBreak = cant
  if (exclude) cage.exclusionAreasBreak = [exclude]
  shared.mcData.blocksArray.forEach(b => { if (b.name.endsWith('_door') && !b.name.includes('iron')) cage.openable.add(b.id) })
  cage.canOpenDoors = true
  bot.collectBlock.movements = cage
  const { equipForBlock } = bot.tool
  const { bestHarvestTool } = bot.pathfinder
  bot.tool.equipForBlock = (b) => holdCollectTool(b, silk)
  bot.pathfinder.bestHarvestTool = (b) => digToolFor(b, { silk: silk && b.type === block.type })
  let release
  collectLock.what = what
  collectLock.done = new Promise((resolve) => { release = resolve })
  // The goals the collect's own run sets. A walk that ends on an empty path leaves its goal set.
  const scope = { over: false }
  const own = new Set()
  const onGoal = (g) => { if (g && watchScope.getStore() === scope) own.add(g) }
  bot.on('goal_updated', onGoal)
  try {
    const collect = () => block.shapes.length ? bot.collectBlock.collect(block) : digInPlace(block, silk)
    const r = await watchedWork(() => pastUnstuck(collect, block, () => collectLock.stops === stops), abandonCollect, scope)
      .catch((e) => {
        if (collectLock.stops !== stops) return
        // Only a failed walk to a drop has an entity on its error.
        if (!e.entity || !['NoPath', 'Timeout', 'OutOfReach'].includes(e.name)) throw e
        return { unreached: e.entity }
      })
    if (collectLock.stops !== stops) throw stopped()
    return r
  } finally {
    bot.removeListener('goal_updated', onGoal)
    // setMovements replans a goal still set.
    if (own.has(bot.pathfinder.goal)) stopPath()
    bot.collectBlock.movements = null   // no stale cage lingering inside the plugin
    bot.tool.equipForBlock = equipForBlock
    bot.pathfinder.bestHarvestTool = bestHarvestTool
    if (prev) bot.pathfinder.setMovements(prev)
    collectLock.what = collectLock.done = null
    release()
  }
}
// Digs a block without a shape from here, which collectblock's ray-hit walk never reaches.
async function digInPlace (block, silk) {
  if (bot.blockAt(block.position)?.type !== block.type) return
  await holdCollectTool(block, silk)
  const drops = []
  // collectblock takes the items that appear within 0.5 of the block's centre in the 10 ticks after the dig.
  const onDrop = (e) => { if (e.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)) <= 0.5) drops.push(e) }
  bot.on('itemDrop', onDrop)
  try {
    await bot.dig(block)
    await bot.waitForTicks(10)
  } finally {
    bot.removeListener('itemDrop', onDrop)
  }
  if (drops.length) await bot.collectBlock.collect(drops)
}
// The digLedger whose run the current code is inside.
const digScope = new AsyncLocalStorage()
// Counts the digs of blocks of ids made in its runs that the server answers with another block.
function digLedger (ids) {
  // How long after its dig, or after the server broke the block, a drop counts as that dig's.
  const DROP_MS = 1000
  // A partial pickup leaves the entity lying after its collect packet, and a full one ends it within 2 ticks.
  const PARTIAL_MS = 250
  // How long after its spawn a drop counts as still coming to rest, and how long a moving one goes between position updates.
  const SETTLE_MS = 2000
  const MOVING_MS = 1100
  // How long after its spawn or its last shift a drop's next push counts as a move after a rest.
  const REST_MS = 3000
  const self = {}
  let mined = 0
  let running = 0
  let ownGoal = null
  const digs = []
  // The count of digs started in its runs, and that count at the last dig of each cell.
  let started = 0
  const startedAt = new Map()
  const drops = new Map()
  // Each drop's dug cell, and its spawn, last position, last move and whether it moved after a rest, by id.
  const origins = new Map()
  const motion = new Map()
  const met = new Set()
  // When each entity's collect packet came, by id.
  const collected = new Map()
  const given = new Set()
  // The count of confirmed digs at each drop's last failed walk, by id.
  const failedAt = new Map()
  // The drops whose walk failed again after a dig confirmed since their first failed walk, in that order.
  const blocked = []
  const listeners = []
  const on = (event, fn) => {
    bot.on(event, fn)
    listeners.push([event, fn])
  }
  // A dig the server answered with the block itself has until the dig time of the tool held at its start to break.
  const deadline = (d) => (d.resent ? Math.max(d.end, d.start + d.toolMs) : d.end) + LEGACY_DIG_CONFIRM_MS
  const close = (d) => {
    if (!d.open) return
    d.open = false
    bot.removeListener(d.event, d.answer)
  }
  // A dig outside any run is the pathfinder's when it set isMining before the dig.
  const ours = () => {
    const store = digScope.getStore()
    return store === self || (store === undefined && running > 0 && !!ownGoal && bot.pathfinder.goal === ownGoal && bot.pathfinder.isMining())
  }
  on('goal_updated', (g) => { if (digScope.getStore() === self) ownGoal = g })
  on('ownDigStart', (block) => {
    if (!block || !ids.includes(block.type) || !ours()) return
    startedAt.set(`${block.position}`, ++started)
    const d = { block, start: Date.now(), end: null, answeredAt: null, toolMs: bot.digTime(block), resent: false, open: true, event: `blockUpdate:${block.position}` }
    // mineflayer's own air write comes after it clears targetDigBlock and before the dig resolves.
    d.answer = (old, now) => {
      if (!now || (d.end === null && bot.targetDigBlock !== block)) return
      if (d.end !== null && Date.now() > deadline(d)) return close(d)
      if (ids.includes(now.type)) {
        d.resent = true
        return
      }
      mined++
      d.answeredAt = Date.now()
      close(d)
    }
    bot.on(d.event, d.answer)
    digs.push(d)
  })
  on('ownDigDone', (block, error) => {
    const d = digs.find((x) => x.block === block && x.end === null)
    if (!d) return
    if (!error) {
      d.end = Date.now()
      return
    }
    close(d)
    digs.splice(digs.indexOf(d), 1)
  })
  // mineflayer emits itemDrop on every metadata update of an item.
  on('itemDrop', (e) => {
    if (met.has(e.id)) return
    met.add(e.id)
    const now = Date.now()
    const near = (v, c) => v >= c - 0.1 && v <= c + 1.1
    // A dig the server answered with the block can still break and drop up to its deadline.
    const timely = (d) => d.end === null || (d.open && now <= deadline(d)) || now <= Math.max(d.end, d.answeredAt ?? d.end) + DROP_MS
    const from = (d) => timely(d) && ['x', 'y', 'z'].every((k) => near(e.position[k], d.block.position[k]))
    const dig = digs.find(from)
    if (!dig) return
    drops.set(e.id, e)
    origins.set(e.id, dig.block.position)
    motion.set(e.id, { born: now, at: e.position.clone(), moved: -Infinity, stirred: false })
  })
  on('entityMoved', (e) => {
    const m = motion.get(e.id)
    if (!m || m.at.distanceTo(e.position) < 0.01) return
    const now = Date.now()
    // The 1.7.10 server sends an item's move once an axis changes by 4/32, else every 60 ticks.
    const pushed = ['x', 'y', 'z'].some((k) => Math.abs(e.position[k] - m.at[k]) >= 4 / 32)
    if (pushed && now - Math.max(m.born, m.moved) >= REST_MS) m.stirred = true
    m.at = e.position.clone()
    m.moved = now
  })
  on('playerCollect', (collector, item) => { if (item) collected.set(item.id, Date.now()) })
  Object.assign(self, {
    async run (work) {
      running++
      try {
        return await digScope.run(self, work)
      } finally {
        running--
      }
    },
    mined: () => mined,
    mark: () => started,
    // Whether a dig of the cell at pos started in its runs after mark.
    dugSince: (pos, mark) => (startedAt.get(`${pos}`) ?? 0) > mark,
    // On 1.7.10 the collect packet comes before the item's destroy.
    lies: (e) => bot.entities[e.id] === e && !(collected.has(e.id) && Date.now() - collected.get(e.id) <= PARTIAL_MS),
    giveUp: (e) => { given.add(e.id) },
    lying: () => [...drops.values()].filter((e) => self.lies(e) && !given.has(e.id)),
    // Records a walk to e that left it lying.
    missed: (e) => {
      if (failedAt.has(e.id) && self.due(e) && !blocked.includes(e)) blocked.push(e)
      failedAt.set(e.id, mined)
    },
    due: (e) => !failedAt.has(e.id) || mined > failedAt.get(e.id),
    // A drop counts as seen within 1 of the cell the body dug, and further off until it moves after a rest.
    watched: (e) => {
      const c = origins.get(e.id)
      const gap = (k) => Math.max(c[k] - e.position[k], 0, e.position[k] - c[k] - 1)
      return !!c && (Math.hypot(gap('x'), gap('y'), gap('z')) <= 1 || !motion.get(e.id).stirred)
    },
    settling: (e) => {
      const m = motion.get(e.id)
      const now = Date.now()
      return !!m && now - m.born < SETTLE_MS && (now - m.moved < MOVING_MS || overPickup(bot.entity.position, e.position))
    },
    blocked: () => [...blocked],
    async settled (over = () => false) {
      while (!over() && digs.some((d) => d.open && d.end !== null && Date.now() <= deadline(d))) await bot.waitForTicks(1)
    },
    stop () {
      for (const [event, fn] of listeners) bot.removeListener(event, fn)
      for (const d of digs) close(d)
    }
  })
  return self
}
// The running collect (who runs it and a promise that settles when it ends) and the count of stopCollect calls.
const collectLock = { what: null, done: null, stops: 0 }
function collectBusy () {
  return Object.assign(new Error(`busy: ${collectLock.what} is collecting`), { reason: 'busy' })
}
// Ends the running collect and refuses the ones waiting for it.
function stopCollect () {
  collectLock.stops++
  if (collectLock.done) abandonCollect()
}
// How long one collect or approach may stand without progress, and how long it may take at most.
const COLLECT_STALL_MS = 4500
const COLLECT_BUDGET_MS = 60000
// Set inside a watchedWork, whose gotos need no watch of their own.
const watchScope = new AsyncLocalStorage()
// Runs work under a stall watch and the budget of one collect, and stop ends it when either trips.
// A dig and the unstuck reflex's rescue count as progress. scope is the watchScope store of work's run, and its over
// turns true once the watch settled, while work can still be running.
function watchedWork (work, stop, scope = { over: false }) {
  // True once the watch tripped. A stall work throws itself keeps its own text.
  let tripped = false
  return guardWork(() => watchScope.run(scope, work), {
    position: () => bot.entity.position,
    onPathUpdate: (fn) => {
      bot.on('path_update', fn)
      return () => bot.removeListener('path_update', fn)
    },
    busy: () => !!bot.targetDigBlock || reflexes.some((r) => r.name === 'unstuck' && r.active),
    stop: () => {
      tripped = true
      stop()
    },
    stallMs: COLLECT_STALL_MS,
    thinkTimeout: bot.pathfinder.thinkTimeout,
    budgetMs: COLLECT_BUDGET_MS
  }).finally(() => { scope.over = true }).catch((e) => {
    if (!tripped || e.reason !== 'stalled') throw e
    const text = e.planning ? e.message : stallText()
    console.log('[path] ' + text)
    throw Object.assign(new Error(text), { reason: 'stalled', planning: e.planning })
  })
}
function stallText () {
  const p = bot.entity.position
  const feet = p.floored()
  const at = `stalled at ${feet.x},${feet.y},${feet.z}`
  const ahead = (dy) => new Vec3(Math.floor(p.x - Math.sin(bot.entity.yaw)), feet.y + dy, Math.floor(p.z - Math.cos(bot.entity.yaw)))
  for (const c of [ahead(0), ahead(1)]) {
    const b = bot.blockAt(c)
    if (b && b.boundingBox === 'block' && seenNow(c)) return `${at} against ${b.name} at ${c.x},${c.y},${c.z}`
  }
  return at
}
function watchGoto (goto) {
  // A goto that finds no path, or none in time, leaves its goal set.
  const settle = (goal) => {
    let plan = null
    // The walk plans again at most once, from the cell the last path ends on.
    let endCell = null
    let replanned = false
    const planned = (r) => {
      plan = r
      const e = r.path[r.path.length - 1]
      endCell = e ? new Vec3(e.x, e.y, e.z).floored() : null
    }
    // The pathfinder plans nothing more from a path's end that misses the goal until its goal is set again.
    const arrived = () => {
      if (replanned || plan?.status !== 'success' || !endCell || bot.pathfinder.goal !== goal) return
      const at = bot.entity.position.floored()
      // The pathfinder also takes the cell above as arrived.
      if (!at.equals(endCell) || goal.isEnd(at) || goal.isEnd(at.offset(0, 1, 0))) return
      replanned = true
      bot.pathfinder.setGoal(goal)
    }
    bot.on('path_update', planned)
    bot.on('physicsTick', arrived)
    return goto(goal).then(() => {
      // An empty partial plan resolves goto while the search goes on.
      const short = plan && plan.path.length === 0 && plan.status !== 'partial' && !goal.isEnd(bot.entity.position.floored())
      if (short && bot.pathfinder.goal === goal) stopPath()
    }, (e) => {
      if (['NoPath', 'Timeout'].includes(e.name) && bot.pathfinder.goal === goal) stopPath()
      throw e
    }).finally(() => {
      bot.removeListener('path_update', planned)
      bot.removeListener('physicsTick', arrived)
    })
  }
  const walk = (asked) => {
    let goal = asked
    // collectblock walks to each drop with a GoalFollow, which ends only in the drop's own cell.
    if (asked?.entity) goal = new GoalPickup(asked.entity, { blockAt: (p) => bot.blockAt(p), known: cellKnown })
    // collectblock walks into reach of each block with a GoalLookAtBlock over bot.world, which reads cells the body has not seen.
    else if (asked instanceof goals.GoalLookAtBlock && asked.world === bot.world) goal = new goals.GoalLookAtBlock(asked.pos, seenWorld(asked.pos), { reach: asked.reach, entityHeight: asked.entityHeight })
    const go = () => goal?.entity ? untilGone(goto, goal) : settle(goal)
    const refusing = refuseTowardFuse(goal)
    return refusing ? refusing.then(go) : go()
  }
  return (goal) => watchScope.getStore() ? walk(goal) : watchedWork(() => walk(goal), stopPath)
}
// Runs walk, a goto or a collect toward block, inside a watchedWork, each time once the unstuck reflex is done. After a
// GoalChanged from that reflex's stop it runs walk again, while its take is the last, more() holds and block stands. It
// returns once block is gone, throws with reason stalled on the fourth such stop and with reason stopped after another take.
async function pastUnstuck (walk, block, more = () => true) {
  const scope = watchScope.getStore()
  const stopped = () => Object.assign(new Error('stopped'), { reason: 'stopped' })
  for (let retries = 0; ; retries++) {
    // The unstuck reflex freeing the body from an earlier walk stops this walk too.
    while (!scope.over && reflexes.some((r) => r.name === 'unstuck' && r.active)) await bot.waitForTicks(1)
    // The watch already ended work.
    if (scope.over) return
    const mark = legs.mark()
    try {
      return await walk()
    } catch (e) {
      if (e.name !== 'GoalChanged' || legs.mark() === mark) throw e
      if (legs.takenSince(mark)?.reflex !== 'unstuck') throw stopped()
      while (!scope.over && reflexes.some((r) => r.name === 'unstuck' && r.active)) await bot.waitForTicks(1)
      // The watch already ended work.
      if (scope.over) throw e
      if (legs.takenSince(mark)?.reflex !== 'unstuck' || !more()) throw stopped()
      if (bot.blockAt(block.position)?.type !== block.type) return
      if (retries === 3) throw Object.assign(new Error(takenText(legs.takenSince(mark))), { reason: 'stalled' })
    }
  }
}
// Rejects with OutOfReach when the drop still lies PICKUP_WAIT_TICKS after the step into the pickup box.
// The pathfinder plans on toward a goal left set, also after a failed goto.
function untilGone (goto, goal) {
  return new Promise((resolve, reject) => {
    const end = () => { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null) }
    const gone = (e) => {
      if (e !== goal.entity) return
      end()
      resolve()
    }
    const failed = (e) => {
      end()
      reject(Object.assign(e, { entity: goal.entity }))
    }
    // goto also resolves on an empty path that ends short of the goal.
    let reached = false
    const arrived = (g) => { if (g === goal) reached = true }
    bot.on('entityGone', gone)
    bot.on('goal_reached', arrived)
    const lies = () => bot.entities[goal.entity.id] === goal.entity
    goto(goal)
      .then(() => reached && stepToPickup(goal.entity))
      .then(async (inside) => {
        for (let i = 0; inside && i < PICKUP_WAIT_TICKS && lies(); i++) await bot.waitForTicks(1)
        return inside && !lies()
      })
      .then((picked) => picked ? resolve() : failed(Object.assign(new Error('the pickup box does not reach the drop from here'), { name: 'OutOfReach' })), failed)
      .finally(() => {
        bot.removeListener('entityGone', gone)
        bot.removeListener('goal_reached', arrived)
      })
  })
}
// The server picks up a block's drop no earlier than 10 ticks after its spawn.
const PICKUP_WAIT_TICKS = 20
// How many ticks a step into the pickup box takes at most, and how close to its end point it stops.
const PICKUP_STEP_TICKS = 20
const PICKUP_STEP_MARGIN = 0.05
// Sneaks to the point of the feet cell nearest drop. The client's item position can trail the 1.7.10 server's by up
// to 4/32 of a block.
async function stepToPickup (drop, cut = () => false) {
  const gone = () => bot.entities[drop.id] !== drop
  const to = pickupStep(bot.entity.position, drop.position)
  const there = () => Math.max(Math.abs(bot.entity.position.x - to.x), Math.abs(bot.entity.position.z - to.z)) < PICKUP_STEP_MARGIN
  if (!gone() && !there()) {
    try {
      await bot.lookAt(new Vec3(to.x, bot.entity.position.y + 1.62, to.z), true)
      bot.setControlState('sneak', true)
      bot.setControlState('forward', true)
      for (let i = 0; i < PICKUP_STEP_TICKS && !cut() && !gone() && !there(); i++) await bot.waitForTicks(1)
    } finally {
      bot.setControlState('forward', false)
      bot.setControlState('sneak', false)
    }
  }
  return gone() || pickupCovers(bot.entity.position, drop.position)
}
function walkGaveUp (e) {
  return e.reason ? { reason: e.reason, hint: e.message } : null
}
// Ends a collect the watch gave up on: its walk, its dig and its wait for a drop pickup.
function abandonCollect () {
  stopPath()
  if (bot.targetDigBlock) bot.stopDigging()
  // A pickup wait that resumes later finds its list cleared and ends.
  const Targets = bot.collectBlock.targets.constructor
  bot.collectBlock.targets.clear()
  bot.collectBlock.targets = new Targets(bot)
}

// planKnown of each cell knownMoves read this physics tick, by ck key, false for an unknown cell.
const PLAN_KNOWN = new Map()
function wirePlanKnownReset () {
  bot.on('physicsTick', () => PLAN_KNOWN.clear())
}
// true for a knownCell, else snowFloor's 'solid', else the shape shapeNear makes out, else doorFloor's 'solid', else null.
function planKnown (p) {
  return knownCell(p) || snowFloor(p) || shapeNear(p) || doorFloor(p)
}
// A door stands only on a block with a solid top.
function doorFloor (p) {
  const up = p.offset(0, 1, 0)
  const b = bot.blockAt(up)
  return b && /_door$/.test(b.name) && b.getProperties().half === 'lower' && knownCell(up) ? 'solid' : null
}
// Block b, known only by its shape, as that shape: its collision and nothing that names it.
function shapeBlock (b, shape) {
  const open = shape === 'air' || shape === 'water'
  const climbable = shape === 'climbable'
  return { position: b.position, type: null, name: shape, boundingBox: b.boundingBox, shapes: b.shapes, height: b.height, physical: b.physical, safe: open || climbable, replaceable: open, liquid: shape === 'water', climbable, canFall: false, openable: false }
}
function planBlock (p) {
  if (seenNow(p)) return bot.blockAt(p)
  const shape = shapeNear(p)
  return shape ? shapeBlock(bot.blockAt(p), shape) : null
}
// Makes m read a cell planKnown rejects as an unloaded one, and a cell known only by its shape as that shape.
function knownMoves (m) {
  const getBlock = m.getBlock.bind(m)
  m.getBlock = (pos, dx, dy, dz) => {
    const b = getBlock(pos, dx, dy, dz)
    // An unloaded cell keeps the pathfinder's reading, neither floor nor way.
    if (!b.position) return b
    const p = b.position
    const k = ck(p.x, p.y, p.z)
    let known = PLAN_KNOWN.get(k)
    if (known === undefined) PLAN_KNOWN.set(k, known = planKnown(p) || false)
    if (known === true) return b
    if (known) return shapeBlock(b, known)
    return { position: p, type: null, name: 'unknown', safe: false, physical: false, replaceable: false, liquid: false, climbable: false, canFall: false, openable: false, height: p.y + 1 }
  }
  return doorCosts(swimCosts(farmlandRule(m)))
}
// Makes m charge 2 more for a step through a door or gate the walk has to click.
function doorCosts (m) {
  const getNeighbors = m.getNeighbors
  m.getNeighbors = (node) => {
    const moves = getNeighbors.call(m, node)
    for (const move of moves) {
      const use = move.toPlace.find((t) => t.useOne)
      if (!use) continue
      const b = m.getBlock(use, 0, 0, 0)
      if (panelAcross(b.name, b.getProperties(), move.x !== node.x ? 'x' : 'z')) move.cost += 2
    }
    return moves
  }
  return m
}
// Makes m charge liquidCost for a move into deep water (water with water above it or no full collision box below) from a cell that is not liquid.
function swimCosts (m) {
  const getNeighbors = m.getNeighbors
  m.getNeighbors = (node) => {
    const moves = getNeighbors.call(m, node)
    if (m.getBlock(node, 0, 0, 0).liquid) return moves
    for (const move of moves) {
      if (m.getBlock(move, 0, 0, 0).name !== 'water') continue
      if (m.getBlock(move, 0, 1, 0).name === 'water' || m.getBlock(move, 0, -1, 0).boundingBox !== 'block') move.cost += m.liquidCost
    }
    return moves
  }
  return m
}
// Marked goals, the goal planPath is searching for, and per strand probe a map from each landing move to its farmland cell.
const TRAMPLE = { goals: new WeakSet(), search: null, probes: new WeakMap() }
// Lets the walk to goal and the plans for it land a drop or a jump on farmland.
function trampleGoal (goal) {
  TRAMPLE.goals.add(goal)
  return goal
}
// Makes m leave out every move that comes down hard on farmland, unless its search is for a goal trampleGoal marked.
function farmlandRule (m) {
  const getNeighbors = m.getNeighbors
  m.getNeighbors = (node) => {
    const goal = TRAMPLE.search ?? bot.pathfinder.goal
    if (!TRAMPLE.goals.has(goal)) return offFarmland(m, getNeighbors, node)
    const moves = getNeighbors.call(m, node)
    const landed = TRAMPLE.probes.get(goal)
    if (landed) markLandings(m, getNeighbors, node, moves, landed)
    for (const move of moves) {
      const bed = liquidJumpBed(m, node, move)
      if (!bed) continue
      move.cost += m.farmlandCost
      if (landed) landed.set(move, bed)
    }
    return moves
  }
  return m
}
// The farmland a jump up out of a liquid cell lands on, else null.
function liquidJumpBed (m, node, move) {
  if (move.parkour || move.y - node.y !== 1 || (move.x === node.x && move.z === node.z) || !m.getBlock(node, 0, 0, 0).liquid) return null
  const b = m.getBlock(move, 0, -1, 0)
  return b.name === 'farmland' ? { x: b.position.x, y: b.position.y, z: b.position.z } : null
}
// Maps each move in moves that lands a drop or a jump on farmland to that farmland cell.
function markLandings (m, getNeighbors, node, moves, landed) {
  const cost = m.farmlandCost
  m.farmlandCost = Infinity
  let priced
  try {
    priced = getNeighbors.call(m, node)
  } finally {
    m.farmlandCost = cost
  }
  priced.forEach((move, i) => { if (move.cost === Infinity) landed.set(moves[i], landingBed(m, node, move)) })
}
// A jump lands on the floor it jumps over when that is farmland.
function landingBed (m, node, move) {
  const over = move.parkour && m.getBlock(node, Math.sign(move.x - node.x), -1, Math.sign(move.z - node.z))
  const { x, y, z } = (over && over.name === 'farmland' ? over : m.getBlock(move, 0, -1, 0)).position
  return { x, y, z }
}
// The moves getNeighbors gives m from node, less every drop or jump that lands on farmland, a jump up out of liquid included.
function offFarmland (m, getNeighbors, node) {
  const cost = m.farmlandCost
  m.farmlandCost = Infinity
  try {
    return getNeighbors.call(m, node).filter((move) => move.cost !== Infinity && !liquidJumpBed(m, node, move))
  } finally {
    m.farmlandCost = cost
  }
}

// Each take of the legs ends every walk route begun before it.
const legs = legLedger()

// A reflex takes the legs from every walk route and from the running job.
function takeLegs (reflex, why) {
  legs.take(reflex, why)
  yieldJob(reflex, why)
}

// ---- reachability pre-check for /goto over planKnown cells.
function airPrecheck(dest, range = 1, goal = null) {
  try {
    const t0 = Date.now()
    if (goal && pickupClosed(goal, dest)) return { verdict: 'no-path', ms: Date.now() - t0 }
    const d0 = dest.floored()
    if (!bot.blockAt(d0)) return { verdict: 'inconclusive', why: 'goal chunk not loaded' }
    const r = Math.max(1, Math.min(3, range))
    const verdicts = new Map()
    const known = (p) => {
      const k = ck(p.x, p.y, p.z)
      let v = verdicts.get(k)
      if (v === undefined) verdicts.set(k, v = planKnown(p) || false)
      return v
    }
    // A door or any other cell made out only as solid walls the flood, as it walls a plan.
    const passable = (b, body, p) => floodPassable(b, body) && known(p) !== 'solid'
    const targets = new Set()
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const p = d0.offset(dx, dy, dz)
      if (!known(p)) return { verdict: 'inconclusive', why: 'cells around the goal are unknown' }
      if (passable(bot.blockAt(p), true, p)) targets.add(ck(p.x, p.y, p.z))
    }
    if (!targets.size) return { verdict: 'sealed', ms: Date.now() - t0 }
    const span = Math.ceil(bot.entity.position.distanceTo(d0)) + 24
    const fill = airFlood({ radius: Math.min(span, 64), cap: 15000, targets, known, passable, knownOnly: true, keepWalls: true, body: true })
    if (fill.reached) return { verdict: 'connected', cells: fill.cells.size, ms: Date.now() - t0 }
    if (fill.capped || fill.cut) return { verdict: 'inconclusive', cells: fill.cells.size, ms: Date.now() - t0 }
    let edge = null
    let best = Infinity
    for (const w of fill.walls.values()) {
      // A wall known only by its shape could be a door or a gate.
      if (known(w) === true) continue
      for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
        const n = w.offset(dx, dy, dz)
        const d = n.distanceTo(d0)
        if (d < best && fill.cells.has(ck(n.x, n.y, n.z))) { best = d; edge = n }
      }
    }
    if (edge) return { verdict: 'unseen', edge, cells: fill.cells.size, ms: Date.now() - t0 }
    return { verdict: 'walled', cells: fill.cells.size, ms: Date.now() - t0 }
  } catch (e) { return { verdict: 'inconclusive', why: e.message } }
}
// Gives the planner's start cell and fits(p), whether a body fits at feet cell p as the planner reads it.
function planFits (passUnknown) {
  const m = bot.pathfinder.movements
  m.clearCollisionIndex()
  m.updateCollisionIndex()
  const start = bot.pathfinder.startCell(bot.entity.position)
  const free = passUnknown(start)
  const open = (p) => {
    if (p.x === start.x && p.z === start.z && (p.y === start.y || p.y === start.y + 1)) return true
    const b = m.getBlock(p, 0, 0, 0)
    if (!b.position || b.type === null) return b.safe || free
    return b.safe || (m.canOpenDoors && b.openable) || m.safeToBreak(b)
  }
  return { start, fits: (p) => open(p) && open(p.offset(0, 1, 0)) }
}
// The cells of a flood from seeds that closes without reaching start, else null.
function closedFlood (at, seeds, start, fits) {
  const fill = airFlood({ seed: at, seeds, cap: 64, targets: new Set([ck(start.x, start.y, start.z)]), passable: (b, body, p) => fits(p), body: true })
  return fill.reached || fill.capped || fill.cut ? null : fill.cells
}
// Whether a flood from the pickup goal's end cells closes without reaching the planner's start cell.
function pickupClosed (goal, dest) {
  // A walk from here gives up without moving the body.
  const stuck = (start) => goal.heuristic(start) === 0 && flatTo(dest.offset(0.5, 0, 0.5)) <= 2
  // An unknown or unloaded cell passes only while the walk can move the body.
  const { start, fits } = planFits((start) => !stuck(start))
  const at = goal.at.floored()
  const seeds = []
  // isEnd holds only for feet from 2 below the drop's cell to 1 above it.
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -2; dy <= 1; dy++) {
    const p = at.offset(dx, dy, dz)
    if (goal.isEnd(p) && fits(p)) seeds.push(p)
  }
  return !!closedFlood(at, seeds, start, fits)
}
// Whether no end cell of goal within box.reach of at, measured from box.eye above the feet, connects to the planner's start cell through cells the planner knows a body fits in.
function blockWalkClosed (goal, at, box) {
  if (!(box?.reach > 0 && Number.isFinite(box.reach))) return false
  const { reach, eye = 0 } = box
  const t0 = Date.now()
  const said = (verdict, why = '') => {
    console.log(`[path] block walk to ${at.x},${at.y},${at.z}: ${verdict}, ${Date.now() - t0} ms${why}`)
    return verdict === 'closed'
  }
  try {
    // An unknown or unloaded cell blocks.
    const { start, fits } = planFits(() => false)
    const ends = []
    const flat = Math.floor(reach)
    for (let dx = -flat; dx <= flat; dx++) for (let dy = -Math.floor(reach + eye); dy <= Math.floor(reach - eye); dy++) for (let dz = -flat; dz <= flat; dz++) {
      if (dx * dx + (dy + eye) ** 2 + dz * dz <= reach * reach) ends.push(at.offset(dx, dy, dz))
    }
    ends.sort((a, b) => a.distanceSquared(start) - b.distanceSquared(start))
    // A cell inside a flood that closed closes too.
    const shut = new Set()
    for (const p of ends) {
      if (shut.has(ck(p.x, p.y, p.z)) || !fits(p) || !goal.isEnd(p)) continue
      const cells = closedFlood(at, [p], start, fits)
      if (!cells) return false
      for (const k of cells) shut.add(k)
    }
    return said('closed')
  } catch (e) {
    return said('open', `, check failed: ${e.message}`)
  }
}

// ---- GATE MANNERS (07-15, built the day the chickens fled): the pathfinder and the unstuck reflex
// open doors/gates and never close them — pen integrity and safe retreat both die on that habit.
// Every opener routes through bot.activateBlock (pathfinder index.js useOne + reflex + verbs), so ONE
// wrap sees every door I open. Post-toggle it reads the real state (/blockat ethic: verify, don't
// assume): opened → remembered in PENDING_DOORS; closed → forgotten. closeDoorsBehind shuts each
// remembered door once I went through it and stand clear, per doorStep, and the wrap's own
// post-read then self-cleans the list. The helmsman's doors are untouched — only MY opens are remembered.
// If I overshoot reach before it shuts (sprint/fall), it says so ONCE — an honest handoff, no lie.
const PENDING_DOORS = []
const isManneredDoor = (b) => b && /(_door|_fence_gate)$/.test(b.name) && b.name !== 'iron_door'
function wireGateManners () {
  bot.once('spawn', () => {
    try {
      const origActivate = bot.activateBlock.bind(bot)
      // Pending 1.7.10 toggles, keyed by the door's lower half or the gate's cell.
      const toggling = new Map()
      bot.activateBlock = async (block, ...a) => {
        if (!isManneredDoor(block)) return origActivate(block, ...a)
        if (!LEGACY_1710) return mannered(block, a)
        // A click on either half of a 1.7.10 door toggles the lower half.
        const upper = (block.getProperties?.() || {}).half === 'upper'
        const door = (upper ? block.position.offset(0, -1, 0) : block.position).toString()
        // A second click would toggle the door back.
        if (!toggling.has(door)) toggling.set(door, mannered(block, a).finally(() => toggling.delete(door)))
        return toggling.get(door)
      }
      const mannered = async (block, a) => {
        const openAt = (b) => !!(b && b.getProperties && (b.getProperties() || {}).open)
        const key = block.position.toString()
        const event = `blockUpdate:${key}`
        let listener = null
        let timer = null
        let settle = null
        try {
          // On 1.7.10 a clicked upper half first echoes its old state.
          const toggled = LEGACY_1710 && new Promise((resolve) => {
            settle = resolve
            const was = openAt(bot.blockAt(block.position))
            // A world switch sends a null block.
            listener = (old, now) => { if (!now || openAt(now) !== was) resolve() }
            bot.on(event, listener)
          })
          const r = await origActivate(block, ...a)
          // The click is written after mineflayer's look, which can outlast the deadline.
          if (toggled) timer = setTimeout(settle, LEGACY_DOOR_TOGGLE_MS)
          try {
            if (toggled) await toggled
            else await bot.waitForTicks(2)
            const open = openAt(bot.blockAt(block.position))
            const idx = PENDING_DOORS.findIndex(d => d.key === key)
            if (open && idx < 0) PENDING_DOORS.push({ key, pos: block.position.clone(), t: Date.now(), warned: false })
            else if (!open && idx >= 0) { PENDING_DOORS.splice(idx, 1); console.log('[bot] manners: closed behind me at ' + key) }
          } catch (e) {}
          return r
        } finally {
          if (listener) bot.removeListener(event, listener)
          clearTimeout(timer)
        }
      }
    } catch (e) { console.log('[bot] gate-manners wrap skipped: ' + e.message) }
  })
}
// Runs every physics tick, as a sprint crosses the reach band in about 0.3 s.
function closeDoorsBehind () {
  if (!PENDING_DOORS.length) return
  const now = Date.now()
  for (let i = PENDING_DOORS.length - 1; i >= 0; i--) {
    const d = PENDING_DOORS[i]
    const act = doorStep(d, bot.entity.position, now)
    if (act === 'wait') continue
    const b = bot.blockAt(d.pos)
    if (!isManneredDoor(b) || !(b.getProperties() || {}).open) { PENDING_DOORS.splice(i, 1); continue }
    if (act === 'close') {
      // The server's block update outlasts the wrap's post-read.
      if (now < (d.retryAt || 0)) continue
      d.retryAt = now + 1000
      bot.activateBlock(b).catch(() => {})                       // wrapped call — its post-read cleans the list
    } else if (!d.warned) { d.warned = true; emitEvent('manners', 'door left OPEN at ' + d.key + ' — out of reach, pilot decide') }
    else if (now - d.t > 60000) PENDING_DOORS.splice(i, 1)
  }
}

// ---- no-legal-move check: a canDig=false walker boxed in (e.g. self-trapped in its own dig) has
// NO first move, and the pathfinder rejects with a cryptic "Path was stopped". Detect it and say it.
function hasLegalMove() {
  try {
    const o = bot.entity.position.floored()
    // With no move found, an unknown neighbour cell makes the answer true.
    let unknown = false
    const known = (x, y, z) => {
      const p = new Vec3(x, y, z)
      if (knownCell(p) || bodyTouches(p)) return true
      unknown = true
      return false
    }
    const at = (x, y, z) => (known(x, y, z) ? bot.blockAt(new Vec3(x, y, z)) : null)
    const open = (x, y, z) => { const b = at(x, y, z); return b && floodPassable(b, true) }
    const solid = (x, y, z) => { const b = at(x, y, z); return b && b.boundingBox === 'block' }
    const wet = (x, y, z) => { const b = at(x, y, z); return b && b.name.includes('water') }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = o.x + dx, z = o.z + dz
      if (open(x, o.y, z) && open(x, o.y + 1, z)) {           // walk flat / step or swim down (≤3)
        if (wet(x, o.y, z)) return true
        for (let dy = 0; dy >= -3 && known(x, o.y + dy - 1, z); dy--) if (solid(x, o.y + dy - 1, z)) return true
      }
      // step UP 1: tread ahead solid, its feet+head open, and my own launch headroom open
      if (solid(x, o.y, z) && open(x, o.y + 1, z) && open(x, o.y + 2, z) && open(o.x, o.y + 2, o.z)) return true
    }
    return unknown
  } catch (e) { return true }                                  // uncertain -> don't block the attempt
}

// pathfinder.stop() while the pathfinder is IDLE latches a pending stop that silently aborts the
// NEXT path ("Path was stopped before it could be completed" on a perfectly good goal — the
// long-mysterious "stale latch"). Only ever stop a pathfinder that actually has a goal or motion.
function safeStop () {
  try { if (bot.pathfinder.goal || bot.pathfinder.isMoving()) bot.pathfinder.stop() } catch (e) {}
}
// Stops the pathfinder at once. A goal set right after it stands, while safeStop() alone latches a
// stop that cancels the next goal.
function stopPath () {
  safeStop()
  bot.pathfinder.setGoal(null)
}

// Ends every walk route, job and movement for an unexplained hit, a path still being planned included.
function freezeBody () {
  takeLegs('hurt', 'freeze after an unexplained hit')
  stopPath()
  try { bot.clearControlStates() } catch (e) {}
}

// When the drown rescue lets go of jump.
let swimUpUntil = 0
// Holds jump for ms to surface.
function swimUp (ms) {
  swimUpUntil = Date.now() + ms
  bot.setControlState('jump', true)
  setTimeout(() => { try { if (Date.now() >= swimUpUntil) bot.setControlState('jump', false) } catch (e) {} }, ms)
}
// The drown reflex's running hold on jump, null when none runs.
let afloat = null
// Holds jump until the body stands on ground with its head out, the pathfinder gets a goal or the legs are taken.
function holdAfloat () {
  dropAfloat()
  const taken = legs.mark()
  const wet = (dy) => bot.blockAt(bot.entity.position.offset(0, dy, 0))?.name === 'water'
  const tick = () => {
    if ((bot.entity.onGround && !wet(1.6)) || legs.mark() !== taken) return dropAfloat()
    swimUpUntil = Infinity
    bot.setControlState('jump', true)
  }
  const goal = (g) => { if (g) dropAfloat() }
  afloat = { tick, goal }
  bot.on('physicsTick', tick)
  bot.on('goal_updated', goal)
  tick()
}
function dropAfloat () {
  if (!afloat) return
  bot.removeListener('physicsTick', afloat.tick)
  bot.removeListener('goal_updated', afloat.goal)
  afloat = null
  swimUpUntil = 0
  bot.setControlState('jump', false)
}

// The pathfinder's own path array, which it shifts as the feet reach each node. It is stale while the pathfinder
// is not moving.
let livePath = []
function wireLivePath () {
  bot.on('path_update', (r) => { livePath = r.path })
}
// True from a sprint jump's take-off until the body stands on the ground short of the next node.
let hopping = false
// The step of the straight run the last sprint jump took off along.
let hopDir = null
// True while sprintTick holds jump.
let jumpHeld = false
// Ticks off the path nodes a hop passed.
function skipPassedNodes () {
  if (!hopping || !bot.pathfinder.isMoving()) return
  const passed = passedNodes(livePath, bot.entity.position, hopDir)
  livePath.splice(0, passed)
  if (!passed && bot.entity.onGround) hopping = false
}
// Lets go of a sprint jump the pathfinder no longer steers. Its resets on a block update, a chunk load and a
// moved goal keep the control states it set.
function releaseJump () {
  if (!hopping && !jumpHeld) return
  hopping = false
  jumpHeld = false
  for (const c of ['jump', 'sprint', 'forward']) bot.setControlState(c, false)
}
// The last [sprint] line, the goal of its walk and its time.
let sprintSaid = { line: null, goal: null, at: 0 }
// Holds jump on top of the pathfinder's sprint along a straight, flat stretch.
function sprintTick () {
  if (!bot.pathfinder.isMoving()) return releaseJump()
  const combat = reflexes.find(r => r.name === 'combat')
  const why = !bot.sprintEffective() ? 'not sprinting' : noJumpReason({
    path: livePath,
    pos: bot.entity.position,
    onGround: bot.entity.onGround,
    blockAt: (p) => bot.blockAt(p),
    inWater: bot.entity.isInWater,
    food: bot.food,
    fighting: combat.active || Date.now() < combat._fleeUntil
  })
  // A new goal logs at once, a changed decision at most every 5 s, and 'off the ground' never logs.
  const line = why ? `no jump: ${why}` : 'jump held'
  const goal = bot.pathfinder.goal
  if (why !== 'off the ground' && (goal !== sprintSaid.goal || (line !== sprintSaid.line && Date.now() - sprintSaid.at >= 5000))) {
    sprintSaid = { line, goal, at: Date.now() }
    const p = bot.entity.position.floored()
    console.log(`[sprint] ${line} at ${p.x} ${p.y} ${p.z}`)
  }
  jumpHeld = !why
  if (jumpHeld) {
    bot.setControlState('jump', true)
    hopping = true
    hopDir = nodeStep(livePath[0], livePath[1])
  }
}

// The goto route whose walk keeps the food floor, null when none runs.
let gotoRoute = null
// The replans spent since the sprint was lowered, and whether a path planned since holds a sprint gap.
let sprintReplans = 0
let staleGap = false
// Sets the sprint of the movements the pathfinder walks on now. A raise applies at once. A lowering waits for the
// ground, out of water, no hop and no parkour jump next, then replans a path that still holds a sprint gap.
function sprintSwitch () {
  const m = bot.pathfinder.movements
  if (!m) return
  const combat = reflexes.find(r => r.name === 'combat')
  // A goto plans and eats while the pathfinder has no goal.
  const goto = !!gotoRoute && (!bot.pathfinder.goal || bot.pathfinder.goal === gotoRoute.goal)
  if (sprintAllowed({ food: bot.food, goto, fighting: combat.fightBusy() })) {
    m.allowSprinting = true
    return
  }
  if (m.allowSprinting) {
    const ahead = bot.pathfinder.isMoving() ? livePath : []
    if (!bot.entity.onGround || bot.entity.isInWater || hopping || ahead[0]?.parkour) return
    m.allowSprinting = false
    sprintReplans = 0
    staleGap = gapAhead(ahead)
  }
  // A replan sends no goal_updated, so the walk attempt on the goal goes on.
  if (staleGap && sprintReplans < 2) {
    staleGap = false
    sprintReplans++
    bot.pathfinder.setMovements(m)
  }
}
// Leaves a sprint gap planned while the sprint is lowered to sprintSwitch, since the pathfinder stores the path only after this event.
function sprintGapCheck (r) {
  const m = bot.pathfinder.movements
  if (m && !m.allowSprinting && gapAhead(r.path)) staleGap = true
}

// The block of the last wedge lift and when it was, null before the first.
let lastLift = null
// Ahead of the pathfinder's listener, so it never steers back to a node a hop passed.
function beforePathfinder () {
  if (!shared.ready || !bot.entity) return
  try { liftWedge() } catch (e) { console.log('[wedge] ' + e.message) }
  try { skipPassedNodes() } catch (e) { console.log('[sprint] ' + e.message) }
  try { sprintSwitch() } catch (e) { console.log('[sprint] ' + e.message) }
}
// After the pathfinder's listener, so these act on the control states it just set.
function afterPathfinder () {
  if (!shared.ready || !bot.entity) return
  try { sprintTick() } catch (e) { console.log('[sprint] ' + e.message) }
  try { closeDoorsBehind() } catch (e) { console.log('[doors] ' + e.message) }
}
// The plugin loader adds the pathfinder's listener on inject_allowed, after bot.js has run.
function wirePathfinderTicks () {
  bot.prependListener('physicsTick', beforePathfinder)
  bot.once('inject_allowed', () => bot.on('physicsTick', afterPathfinder))
  bot.on('path_reset', () => { try { releaseJump() } catch (e) { console.log('[sprint] ' + e.message) } })
  bot.on('path_update', sprintGapCheck)
  bot.on('forcedMove', () => { try { liftWedge() } catch (e) { console.log('[wedge] ' + e.message) } })
}

// The status of the last path_update.
let lastPathStatus = null
// One bot.log line per pathfinder event, and per planning for its partial updates.
function wirePathLog () {
  bot.on('goal_reached', () => console.log('[path] goal reached'))
  bot.on('path_update', (r) => {
    const use = r.path.flatMap((n) => n.toPlace || []).find((t) => t.useOne)
    const door = use ? `, door ${use.x},${use.y},${use.z}` : ''
    if (r.status !== 'partial' || lastPathStatus !== 'partial') console.log(`[path] update ${r.status}, ${r.path.length} nodes${door}`)
    lastPathStatus = r.status
  })
  bot.on('path_reset', (reason) => console.log(`[path] reset ${reason}`))
  bot.on('path_stop', () => console.log('[path] stop'))
}

// maxY is exclusive.
function worldColumn () {
  return { minY: bot.game.minY, maxY: bot.game.minY + bot.game.height }
}

// What resolveTarget reads, gated by what the bot perceives.
function walkSources () {
  let fill = null
  return {
    blockAt: (p) => bot.blockAt(p),
    column: worldColumn(),
    waypoint: (name) => waypoints.get(name),
    player: (name) => playerEntity(name),
    crumb: (name) => {
      const c = playerCrumbs[name]
      return c ? { pos: c.pos, nametag: c.nametag, agoSec: Math.round((Date.now() - c.t) / 1000) } : null
    },
    known: (en) => entityPerceptible(en, fill ??= reflexes.find(r => r.name === 'combat').fairFill(bot)),
    nametag: nametagVisible,
    visibleBlock: (name) => nearestVisible(resolveBlockIds(name), 64),
    cellKnown,
    seenNow,
    feetY: bot.entity.position.y,
    here: bot.entity.position.clone()
  }
}

// Whether the feet stand where a walk to the waypoint arrives.
function standsAtWaypoint (name) {
  const r = resolveTarget({ waypoint: name }, walkSources())
  return !!r.goal && arrivedAt(r.goal, bot.entity.position)
}

const WALK_HINTS = {
  'no-path': 'no known way there. A walk crosses only the open surface and cells I have seen or make out within 16, so unseen ground may still hold one. Look or light the way, pick an open point, or dig with /dig_stair or /dig_tunnel',
  walled: 'reachable only by digging. Decide if a /dig_stair or /dig_tunnel is worth it, or pick an open point',
  sealed: 'pick an open cell, or carve to it deliberately with /dig_stair or /dig_tunnel, your call',
  stalled: 'goal is likely unreachable without digging. Decide if it is worth a /dig_stair or /dig_tunnel, or pick a reachable point',
  'not-reached': 'call /goto again, or pick a reachable point',
  stopped: 'check /jobs, wait a beat, try again',
  bunker: BUNKER_WALK,
  'boxed-in': 'dig out deliberately (/dig_stair toward open space), the pathfinder cannot help from here',
  'no-floor': 'nothing to stand on in that column, pick another point',
  budget: 'try again to continue, or shorten the goal',
  risky: 'risk says what is wrong and plan holds the numbers. Pick another point, or walk it anyway with accept',
  unresolved: 'the target is unloaded or out of sight from here, so there is no plan yet. Walk toward it first',
  'unseen-way': 'the way there runs through cells I have not seen or made out within 16. Walk to edge, look or light the way, then try again',
  // Follows "the cell is <block>: ".
  solid: 'a goto names the feet cell, pick the open cell beside it'
}
// The reply reason for each way a walk attempt ends short of the goal.
const WALK_FAILED = { done: 'not-reached', emptied: 'not-reached', stalled: 'stalled', 'no-path': 'no-path', timeout: 'no-path', stopped: 'stopped' }

// edge is the cell an unseen way runs out at.
function walkReply (r, reason, edge) {
  const me = bot.entity.position
  const inside = (reason === 'stalled' || reason === 'boxed-in') && insideBlock()
  const way = (reason === 'no-path' || reason === 'unseen-way') && wayHint(r, edge)
  const solid = reason === 'solid' && `the cell is ${r.solid}: ${WALK_HINTS.solid}`
  const iron = reason === 'walled' && ironDoorAhead(r.cell || r.toward)
  const walled = iron && `${WALK_HINTS.walled}. ${ironHint(iron)}`
  const hint = inside ? `I am inside the ${inside.name} at ${inside.x},${inside.y},${inside.z}: step or dig out of it` : solid || way || walled || (reason && WALK_HINTS[reason]) || null
  const reply = { arrived: !reason, kind: r.kind, target: r.target, pos: round(me), dist: null, reason: reason || null, hint }
  if (r.agoSec !== undefined) reply.agoSec = r.agoSec
  // Adjacent: the feet end outside the goal cell, within 1.5 of its floor centre.
  if (r.cell && !r.nametag) {
    const c = r.cell
    const near = Math.hypot(c.x + 0.5 - me.x, c.y - me.y, c.z + 0.5 - me.z) <= 1.5
    if (near && !arrivedAt(new goals.GoalBlock(c.x, c.y, c.z), me)) reply.adjacent = true
  }
  // A nametag target is aimed at from the centre of its 5-block cube.
  const aim = r.nametag ? crumbCentre(r.cell) : r.cell ? { x: r.cell.x + 0.5, z: r.cell.z + 0.5 } : r.toward
  if (!aim) return reply
  const dist = Math.hypot(aim.x - me.x, aim.z - me.z)
  if (!r.nametag) return { ...reply, dist: +dist.toFixed(1) }
  return { ...reply, dist: Math.round(dist / 5) * 5, bearing: compass(aim.x - me.x, aim.z - me.z) }
}

// The ore a walk passes in lit sight or touches, within 4 of a cell it stands in.
// With moved false it reports a walk that never left its first cell too.
function oreSight ({ moved = true } = {}) {
  // Two past WAY, for the cells a walk passes between two sweeps.
  const SWEEP_RADIUS = 6
  const SWEEP_MS = 250
  const WAY = 4
  // The eye to block centre distance /digat digs from without walking.
  const DIG_REACH = 4.2
  const VEINS = 8
  const KEPT = 256
  const way = new Map()
  const ores = new Map()
  let swept = null
  let sweptAt = -Infinity
  const keep = (pos, b) => {
    const here = bot.entity.position
    const at = ck(pos.x, pos.y, pos.z)
    const reached = here.offset(0, 1.62, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) <= DIG_REACH
    if (ores.has(at)) ores.get(at).reached ||= reached
    else if (b) {
      ores.set(at, { name: b.name, pos, reached })
      if (ores.size > KEPT) {
        const count = new Map()
        for (const o of ores.values()) count.set(o.name, (count.get(o.name) || 0) + 1)
        const most = [...count].reduce((a, c) => c[1] > a[1] ? c : a)[0]
        const far = [...ores].filter(([, o]) => o.name === most).reduce((a, c) => here.distanceTo(c[1].pos) > here.distanceTo(a[1].pos) ? c : a)
        ores.delete(far[0])
      }
    }
  }
  const sweep = (k) => {
    swept = k
    sweptAt = Date.now()
    const here = bot.entity.position
    try {
      for (const [at, o] of ores) if (here.distanceTo(o.pos) <= SWEEP_RADIUS && seenNow(o.pos) && bot.blockAt(o.pos)?.name !== o.name) ores.delete(at)
      for (const { pos } of findVisible(oreIds(), SWEEP_RADIUS, 32)) keep(pos, bot.blockAt(pos))
    } catch (e) { console.log(`[ores] sweep failed: ${e.message}`) }
  }
  const stand = () => {
    const feet = bot.entity.position.floored()
    const k = ck(feet.x, feet.y, feet.z)
    way.set(k, feet)
    return k
  }
  // touched: cells the body touches now.
  const step = (touched = []) => {
    const k = stand()
    if (k !== swept && Date.now() - sweptAt >= SWEEP_MS) sweep(k)
    for (const p of touched) {
      const b = bot.blockAt(p)
      if (b && oreIds().includes(b.type)) keep(p, b)
    }
  }
  // The blockUpdate listeners of the dug cells, until report.
  const answers = []
  // A server that refuses the dig of dug resends its ore, which keeps it.
  const drop = (dug) => {
    for (const [at, o] of ores) {
      if (!o.pos.equals(dug)) continue
      ores.delete(at)
      const event = `blockUpdate:${dug}`
      const resent = (old, b) => { if (b?.name === o.name) ores.set(at, o) }
      bot.once(event, resent)
      answers.push([event, resent])
    }
  }
  // { ores, oresMore } for a walk that left its first cell (unless moved is false) and saw ore, else {}.
  const tally = () => {
    const k = stand()
    if (moved && way.size < 2) return {}
    if (k !== swept) sweep(k)
    const cells = [...way.values()]
    const onWay = (p) => cells.some((c) => Math.min(p.distanceTo(c), p.distanceTo(c.offset(0, 1, 0))) <= WAY)
    // An ore out of sight now counts as it was last seen.
    const stands = (o) => !seenNow(o.pos) || bot.blockAt(o.pos)?.name === o.name
    const veins = []
    for (const [at, o] of ores) {
      if (!onWay(o.pos) || !stands(o)) continue
      const joined = veins.filter((v) => sameVein(v, o.name, o.pos))
      const vein = joined[0] || new Map()
      if (!joined.length) veins.push(vein)
      for (const other of joined.slice(1)) {
        for (const [key, ore] of other) vein.set(key, ore)
        veins.splice(veins.indexOf(other), 1)
      }
      vein.set(at, o)
    }
    if (!veins.length) return {}
    const here = bot.entity.position
    const gap = (o) => here.distanceTo(o.pos.offset(0.5, 0.5, 0.5))
    // A vein is named by its nearest reached block, else its nearest block.
    const named = veins.map((v) => {
      const best = [...v.values()].sort((a, b) => (b.reached - a.reached) || (gap(a) - gap(b)))[0]
      return { ...best, n: v.size, d: gap(best) }
    }).sort((a, b) => a.d - b.d)
    // Each ore name's nearest vein gets a slot before any name gets a second.
    const names = new Set()
    const first = []
    for (const v of named) if (!names.has(v.name)) { names.add(v.name); first.push(v) }
    const picked = new Set(first.slice(0, VEINS))
    for (const v of named) if (picked.size < VEINS) picked.add(v)
    const text = ({ name, n, pos, reached }) => `${name}${n > 1 ? ' x' + n : ''} ${pos.x},${pos.y},${pos.z}${reached ? '' : ' unreached'}`
    const out = { ores: named.filter((v) => picked.has(v)).map(text) }
    if (named.length > picked.size) out.oresMore = named.length - picked.size
    return out
  }
  const report = () => {
    for (const [event, resent] of answers.splice(0)) bot.removeListener(event, resent)
    try { return tally() } catch (e) {
      console.log(`[ores] report failed: ${e.message}`)
      return {}
    }
  }
  step()
  return { step, drop, report }
}

// With ores, end() returns oreSight's report of the walk.
function walkRoute ({ ores = false } = {}) {
  const mark = legs.mark()
  const route = { goal: null, taken: false, mark }
  const onGoal = (g) => { if (g && g !== route.goal) route.taken = true }
  const deadline = routeDeadline({ onExpire: () => releaseGoal(route) })
  let last = bot.entity.position.clone()
  let walked = 0
  const seen = ores ? oreSight() : null
  const onMove = () => {
    const p = bot.entity.position
    const stride = Math.hypot(p.x - last.x, p.z - last.z)
    // A server teleport is no walk.
    if (stride < 4) walked += stride
    last = p.clone()
    if (seen) seen.step()
  }
  bot.on('goal_updated', onGoal)
  bot.on('move', onMove)
  route.expired = deadline.expired
  route.left = deadline.left
  route.stopped = () => route.taken || legs.mark() !== mark
  // The horizontal distance the body moved during the route.
  route.walked = () => Math.round(walked * 10) / 10
  route.end = () => {
    deadline.cancel()
    bot.removeListener('goal_updated', onGoal)
    bot.removeListener('move', onMove)
    releaseGoal(route)
    const ores = seen ? seen.report() : undefined
    const meals = route.meal ? mealReport(route.meal) : null
    return meals ? { ...ores, ...meals } : ores
  }
  return route
}

// A stopped reply names the reflex that took the legs since mark, a legs.mark().
function namedStop (reply, mark) {
  const taken = reply.reason === 'stopped' ? legs.takenSince(mark) : null
  return taken ? { ...reply, takenBy: takenText(taken) } : reply
}

// Clears the route's own goal, never one someone else set.
function releaseGoal (route) {
  if (route.goal && bot.pathfinder.goal === route.goal) stopPath()
}

// Why the route is over, or null.
function routeEnd (route) {
  if (bunker.building) return 'bunker'
  if (route.expired()) return 'budget'
  if (route.stopped()) return 'stopped'
  return null
}

function pause (route, ms) {
  return new Promise(resolve => setTimeout(resolve, Math.min(ms, route.left())))
}

// Resolves once quietMs pass without a position packet from the server, at the latest after maxMs.
function serverSettled (quietMs = 250, maxMs = 1000) {
  return new Promise((resolve) => {
    let quiet = null
    const done = () => {
      clearTimeout(quiet)
      clearTimeout(cap)
      bot.removeListener('forcedMove', rearm)
      resolve()
    }
    const rearm = () => {
      clearTimeout(quiet)
      quiet = setTimeout(done, quietMs)
    }
    const cap = setTimeout(done, maxMs)
    bot.on('forcedMove', rearm)
    rearm()
  })
}

// An arrival counts where the server puts the body, after its corrections. A goto route stops to eat when a meal is due.
async function walkOnce (goal, route, stallMs) {
  if (routeEnd(route)) return routeEnd(route)
  const refusing = refuseTowardFuse(goal, route)
  if (refusing) {
    await refusing
    if (routeEnd(route)) return routeEnd(route)
  }
  route.goal = goal
  const loop = route.loop
  const due = (route.meal || loop) && (() => (route.meal && mealDue(route.meal) && 'hungry') || (loop && loop.tripped && !loop.paused && 'looping') || null)
  for (;;) {
    if (route.meal && mealDue(route.meal)) {
      await eatOnTheWay(route)
      if (routeEnd(route)) return routeEnd(route)
      continue
    }
    const how = await walkAttempt(bot, goal, { stallMs, thinkTimeout: bot.pathfinder.thinkTimeout, due })
    if (how === 'hungry' && !routeEnd(route)) continue
    if (how === 'done') await serverSettled()
    if (how === 'changed') route.taken = true
    if (routeEnd(route)) return routeEnd(route)
    if (['stalled', 'looping', 'timeout', 'no-path', 'emptied'].includes(how)) releaseGoal(route)
    return how
  }
}

// Why a goto walk at the food floor or below takes no meal for now, null when nothing lasting stops it. Each reason
// reads as the end of a hungry reply.
function mealBlock (meal) {
  const combat = reflexes.find(r => r.name === 'combat')
  if (combat.fightBusy()) return 'in a fight, no meal'
  if (pouring()) return 'the fire reflex held the hand, no meal'
  const sole = soleClaim()
  if (sole) return `${sole.what} held the hand, no meal`
  const job = jobs.list().find(j => j.status === 'running' && !j.cancelled)
  if (job) return `job ${job.id} ${job.name} held the hand, no meal`
  if (!safeFood(['golden_apple'])) return 'no safe food carried, walked without sprinting'
  if (meal.failed >= 2) return 'no meal seen, walked without sprinting'
  if (nearHostiles(combat.fairFill(bot), 16, combat._seenAt).length) return 'a hostile near, no meal'
  return null
}
// True when a goto walk should stop to eat. Keeps the last lasting reason it may not in meal.block. Off the ground,
// in water and on the way into a parkour jump the meal waits.
function mealDue (meal) {
  if (!(bot.food <= SPRINT_FLOOR)) return false
  const block = mealBlock(meal)
  if (block) meal.block = block
  const jump = bot.pathfinder.isMoving() && livePath[0]?.parkour
  return !block && bot.entity.onGround && !bot.entity.isInWater && !jump
}
// Lets go of the route's goal and eats the most filling safe food but a golden apple. A meal the server did not
// confirm counts as failed, and a busy refusal keeps its reason in meal.block.
async function eatOnTheWay (route) {
  const meal = route.meal
  releaseGoal(route)
  const food = safeFood(['golden_apple'])
  const before = bot.food
  try {
    const { confirmed, changed } = await eatFood(food)
    if (changed) {
      meal.meals.push(`${food.name}, food ${before} to ${bot.food}${confirmed ? '' : ' (unconfirmed)'}`)
      meal.block = null
    }
    if (!confirmed) meal.failed++
  } catch (e) {
    if (e.reason === 'busy') meal.block = e.message
    else {
      meal.failed++
      console.log(`[goto] meal failed: ${e.message}`)
    }
  }
}
// The goto reply's meals, and why a walk that ends at the food floor or below ate no more.
function mealReport (meal) {
  const out = meal.meals.length ? { meals: meal.meals } : {}
  if (bot.food <= SPRINT_FLOOR) out.hungry = `food ${bot.food}/20, ${meal.block || 'the walk ended before a meal'}`
  return out
}

// Returns null after a block of progress, else why it made none or why the route ended. A loop trip returns 'looping' whatever the progress.
// With guard, a hop walks nothing when its plan finds no path, and a risky one returns { plan, risk }.
// Without trample, a hop that found no way returns { farmland } when the only way lands on farmland.
async function hopToward (dest, route, { stallMs, segLen, guard, afloat, sprint, trample }) {
  const from = bot.entity.position.clone()
  const dx = dest.x - from.x
  const dz = dest.z - from.z
  const t = Math.min(1, segLen / Math.max(Math.hypot(dx, dz), 1e-6))
  const hx = from.x + dx * t
  const hz = from.z + dz * t
  const hy = dest.y == null ? from.y : from.y + (dest.y - from.y) * t
  const cell = standCell((p) => bot.blockAt(p), hx, hz, hy, worldColumn(), knownCell)
  const goal = cell && typeof cell === 'object' ? new goals.GoalNear(cell.x, cell.y, cell.z, 2) : new goals.GoalNearXZ(hx, hz, 2)
  if (trample) trampleGoal(goal)
  const noWay = async () => (!trample && await farmlandStrand(goal, route, sprint)) || routeEnd(route) || 'no-path'
  if (guard) {
    const planned = await planPath(goal, route, sprint)
    if (!planned) return routeEnd(route)
    if (planned.status === 'noPath') return noWay()
    const plan = summarizePlan(bot.entity.position, planned, planKnown, planBlock, afloat)
    const risk = planRisk(plan, null)
    if (risk) return { plan, risk }
  }
  const how = await walkOnce(goal, route, stallMs)
  if (routeEnd(route)) return routeEnd(route)
  if (how === 'stopped' || how === 'looping') return how
  if (bot.entity.position.distanceTo(from) >= 1) return null
  return how === 'no-path' ? noWay() : 'stalled'
}

function flatTo (p) {
  return Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z)
}

async function drillDoorway (route) {
  await pause(route, 700)
  try { return await doorwayCommit(route) } catch (e) { console.log('[doorway] commit failed: ' + e.message); return null }
}

// The pathfinder's plan for goal from where the body stands, worked out a slice per tick without walking.
// With sprint, each slice plans with the sprint it answers. Null once the route, if given, ended.
async function planPath (goal, route, sprint = null) {
  const m = bot.pathfinder.movements
  const search = bot.pathfinder.getPathFromTo(m, bot.entity.position, goal)
  for (;;) {
    if (sprint) m.allowSprinting = sprint()
    TRAMPLE.search = goal
    let result
    try {
      ({ result } = search.next().value)
    } finally {
      TRAMPLE.search = null
    }
    if (result.status !== 'partial') return result
    await bot.waitForTicks(1)
    if (route && routeEnd(route)) return null
  }
}
// The first farmland cell a plan that may trample lands on, as { farmland }, else null, or why the route ended.
async function farmlandStrand (goal, route, sprint) {
  const probe = trampleGoal(Object.create(goal))
  const landed = new Map()
  TRAMPLE.probes.set(probe, landed)
  const planned = await planPath(probe, route, sprint)
  if (!planned) return routeEnd(route)
  const move = planned.status === 'success' && planned.path.find((n) => landed.has(n))
  return move ? { farmland: landed.get(move) } : null
}
// Null while no fuse is lit, else a promise that rejects with fuseRefusal when the plan for goal closes on the fuse.
function refuseTowardFuse (goal, route = null) {
  if (!litFuse()) return null
  return planPath(goal, route).then((planned) => {
    // A fuse can go out while the plan runs.
    const fuse = planned && litFuse()
    if (fuse && closesOnFuse(planned.path, bot.entity.position, fuse.at)) throw fuseRefusal(fuse)
  })
}

// Makes bot.pathfinder.movements drop every move landing in the zone of a creeper the combat reflex watches,
// while zones.on and until the route ends or zones.restore runs. Null when it watches none.
function creeperZones (route) {
  const combat = reflexes.find(x => x.name === 'combat')
  // A creeper's bound is its radius, or the body's distance to it when the goto first saw it if nearer.
  const bounds = new Map()
  const list = () => {
    const watched = combat && combat.watchedCreepers ? combat.watchedCreepers() : []
    for (const z of watched) if (!bounds.has(z.id)) bounds.set(z.id, Math.min(z.radius, bot.entity.position.distanceTo(z.at)))
    return watched
  }
  if (!list().length) return null
  const m = bot.pathfinder.movements
  const own = Object.hasOwn(m, 'getNeighbors')
  const getNeighbors = m.getNeighbors
  const zones = { on: true, done: false, bounds, list }
  const zoned = (node) => {
    const moves = getNeighbors.call(m, node)
    if (zones.done || !zones.on || routeEnd(route)) return moves
    const watched = list()
    return moves.filter((move) => !watched.some((z) => inCreeperZone(z, move, bounds.get(z.id))))
  }
  m.getNeighbors = zoned
  // A wrapper under a newer one stays installed and passes every move through.
  zones.restore = () => {
    zones.done = true
    if (m.getNeighbors !== zoned) return
    if (own) m.getNeighbors = getNeighbors
    else delete m.getNeighbors
  }
  return zones
}

// Hops toward a target it cannot resolve yet, then walks onto it, retrying a path stop, a stall and a planning timeout once each.
// The walk and each hop are planned first and refused when planRisk objects, unless accept or the target is a nametag. preview answers the plan and walks nothing.
// A walk to a drop retries no planning timeout, and walks nothing when its plan timed out with no path.
// Unless accept, the plan and the walk keep out of the zones of the creepers the combat reflex watches.
// With eat, the walk keeps the food floor and stops to eat, and route.end() adds its meals.
// With trample, the plans, the walk and its hops may land a drop or a jump on farmland.
async function stagedGoto (q, route, { stallMs = 4500, segLen = 18, preview = false, accept = false, eat = false, trample = false } = {}) {
  // With eat, each plan takes the sprint the walk gets.
  const sprint = eat ? () => sprintAllowed({ food: bot.food, goto: true, fighting: reflexes.find(x => x.name === 'combat').fightBusy() }) : null
  const opts = { stallMs, segLen, sprint, trample }
  if (q.block !== undefined && !resolveBlockIds(q.block).length) return { ...walkReply({ kind: 'block', target: { block: q.block } }, 'unknown'), hint: blockRefusal(q.block).message }
  const resolveGoal = () => {
    const out = resolveTarget(q, walkSources())
    if (out.cell) console.log(`[goto] goal ${out.cell.x},${out.cell.y},${out.cell.z}`)
    if (trample && out.goal) trampleGoal(out.goal)
    return out
  }
  let r = resolveGoal()
  if (r.reason) return walkReply(r, r.reason)
  if (!hasLegalMove()) return walkReply(r, 'boxed-in')
  // A plan toward a nametag would end in the player's cube.
  if (preview && (r.toward || r.nametag)) return { ...walkReply(r, 'unresolved'), plan: null }
  const zones = accept || r.nametag ? null : creeperZones(route)
  // A goto begun in water swims out unrefused until one of its plans reaches dry feet.
  const feet = bot.entity.position.floored()
  const afloat = { on: knownCell(feet) && bot.blockAt(feet)?.name === 'water' }
  if (eat && !preview) {
    route.meal = { meals: [], failed: 0, block: null }
    gotoRoute = route
  }
  // The distance from the body to the target, to the centre of its cell once resolved.
  const aim = () => {
    const p = bot.entity.position
    const t = r.cell ? r.cell.offset(0.5, 0, 0.5) : r.toward
    return Math.hypot(t.x - p.x, (t.y ?? p.y) - p.y, t.z - p.z)
  }
  // stuck holds the last drill's answer when it could not cross the door, else null.
  const loop = route.loop = { dist: aim, best: aim(), resets: 0, door: null, since: null, tripped: false, paused: false, trips: 0, stuck: null }
  const onReset = (reason) => countLoop(loop, reason)
  bot.on('path_reset', onReset)
  try {
    // A stalled hop gets the doorway drill again once the bot has moved a block since the last one.
    let drilledAt = null
    const drill = async () => {
      loop.paused = true
      try {
        const out = await drillDoorway(route)
        loop.stuck = out && out.through === false ? out : null
      } finally {
        Object.assign(loop, { paused: false, tripped: false, resets: 0 })
      }
    }
    const gaveUp = (reason) => {
      if (reason?.risk) return { ...walkReply(r, 'risky'), plan: reason.plan, risk: reason.risk }
      if (reason?.farmland) {
        const { x, y, z } = reason.farmland
        return { ...walkReply(r, 'farmland'), hint: `the only known way lands a drop or a jump on the farmland at ${x},${y},${z} and would trample it: pick another point, or if it is the only way off this spot, goto a point just past that block with trample and walk on from there without it, since trample lets the whole walk land on farmland` }
      }
      if (reason !== 'stalled' || !loop.stuck) return walkReply(r, reason)
      const { door: d, why } = loop.stuck
      return { ...walkReply(r, 'door'), hint: `the ${d.name} at ${d.x},${d.y},${d.z} ${why}. Open or close it with activate and walk again, or pick another way` }
    }
    // The first loop trip runs the doorway drill. A second one, or a drill that could not cross, ends the walk at the door.
    const looped = async () => {
      if (loop.trips++ === 0) {
        await drill()
        if (!loop.stuck) return null
      }
      const { stuck } = loop
      const d = stuck ? stuck.door : loop.door
      const secs = Math.round((Date.now() - loop.since) / 1000)
      const why = stuck ? `, and it ${stuck.why}` : ''
      return { ...walkReply(r, 'door'), hint: `stuck at the ${d.name} at ${d.x},${d.y},${d.z}: walked back and forth beside it for ${secs} s without getting nearer${why}. Open or close it with activate and walk again, or pick another way` }
    }
    // A player known now by the nametag is walked toward in hops, each aimed at the cube the nametag shows in.
    while (r.toward || (r.live && flatTo(r.cell) > segLen)) {
      // A coordinate edge names only the axes the query gave.
      if (r.toward && flatTo(r.toward) <= 2) {
        const edge = r.kind === 'coordinate' ? r.target : round(r.toward)
        return { ...walkReply(r, 'unseen-way', edge), edge }
      }
      const stop = await hopToward(r.toward || r.cell, route, { ...opts, guard: !accept && !r.nametag, afloat })
      if (stop === 'looping') {
        const end = await looped()
        if (end) return end
      } else if (stop === 'stalled' && !(drilledAt && bot.entity.position.distanceTo(drilledAt) < 1)) {
        drilledAt = bot.entity.position.clone()
        await drill()
      } else if (stop) return gaveUp(stop)
      r = resolveGoal()
      if (r.reason) return walkReply(r, r.reason)
    }
    // A nametag target's cell is unseen.
    if (!r.nametag) {
      const pre = airPrecheck(r.cell, q.range ?? 0, r.kind === 'drop' ? r.goal : null)
      if (['sealed', 'walled', 'no-path'].includes(pre.verdict)) return walkReply(r, pre.verdict)
      if (pre.verdict === 'unseen') {
        const edge = round(pre.edge)
        return { ...walkReply(r, 'unseen-way', edge), edge }
      }
    }
    // Whether farmlandStrand already planned for r.goal.
    let probed = false
    if (preview || (!accept && !r.nametag)) {
      let planned = await planPath(r.goal, route, sprint)
      if (routeEnd(route)) return walkReply(r, routeEnd(route))
      // With no way round the zones, a way through one is blocked by its creeper.
      if (zones && planned.status === 'noPath') {
        zones.on = false
        planned = await planPath(r.goal, route, sprint)
        zones.on = true
        if (routeEnd(route)) return walkReply(r, routeEnd(route))
        const crossed = planned.status === 'success' && zoneCrossed(zones.list(), planned.path, zones.bounds)
        if (crossed) {
          const { x, y, z } = crossed.cell
          const blocked = { ...walkReply(r, 'creeper'), hint: `a creeper at ${x},${y},${z} blocks the way: wait for it to move, pick another point, or walk anyway with accept` }
          return preview ? { ...blocked, plan: null } : blocked
        }
      }
      if (planned.status === 'noPath' && !trample) {
        probed = true
        const strand = await farmlandStrand(r.goal, route, sprint)
        if (routeEnd(route)) return walkReply(r, routeEnd(route))
        if (strand) return preview ? { ...gaveUp(strand), plan: null } : gaveUp(strand)
      }
      const plan = summarizePlan(bot.entity.position, planned, planKnown, planBlock, afloat)
      if (preview) return { ...walkReply(r, null), arrived: false, plan }
      const askedY = q.waypoint !== undefined ? (waypoints.get(q.waypoint) || {}).y : q.y
      const risk = planRisk(plan, askedY, q.range ?? 0)
      if (risk) return { ...walkReply(r, 'risky'), plan, risk }
      if (r.kind === 'drop' && planned.status === 'timeout' && !planned.path.length) return gaveUp(WALK_FAILED.timeout)
    }
    let retried = false
    let drilled = false
    let marched = false
    for (;;) {
      const how = await walkOnce(r.goal, route, stallMs)
      if (routeEnd(route)) return walkReply(r, routeEnd(route))
      if (arrivedAt(r.goal, bot.entity.position)) {
        if (r.kind === 'drop') await stepToPickup(q.drop, () => !!routeEnd(route))
        return walkReply(r, routeEnd(route))
      }
      if ((how === 'stopped' || how === 'done') && !retried) {
        retried = true
        await pause(route, 350)
      } else if (how === 'looping') {
        const end = await looped()
        if (end) return end
      } else if (how === 'stalled' && !drilled) {
        drilled = true
        await drill()
      } else if (how === 'timeout' && !marched && r.kind !== 'drop') {
        marched = true
        while (flatTo({ x: r.cell.x + 0.5, z: r.cell.z + 0.5 }) > 2) {
          const stop = await hopToward(r.cell, route, { ...opts, guard: !accept && !r.nametag, afloat })
          const end = stop === 'looping' ? await looped() : stop && gaveUp(stop)
          if (end) return end
        }
      } else if (how === 'no-path' && !trample && !probed) {
        probed = true
        const strand = await farmlandStrand(r.goal, route, sprint)
        if (routeEnd(route)) return walkReply(r, routeEnd(route))
        return gaveUp(strand || 'no-path')
      } else return gaveUp(WALK_FAILED[how])
    }
  } finally {
    bot.removeListener('path_reset', onReset)
    route.loop = null
    if (zones) zones.restore()
    if (route.meal && gotoRoute === route) gotoRoute = null
  }
}

// Trips loop on the third stuck reset beside a door in sight that leaves the body no block nearer the target.
function countLoop (loop, reason) {
  if (reason !== 'stuck' || loop.paused) return
  const d = loop.dist()
  if (d <= loop.best - 1) {
    Object.assign(loop, { best: d, resets: 0, since: null, tripped: false, trips: 0, stuck: null })
    return
  }
  const door = doorBeside()
  if (!door) return
  loop.door = door
  loop.since ??= Date.now()
  if (++loop.resets >= 3) loop.tripped = true
}

// Keeps only the target forms the pilot may name, never drop.
function gotoQuery (query) {
  const q = {}
  for (const k of ['x', 'y', 'z']) if (query[k] !== undefined) q[k] = parseFloat(query[k])
  for (const k of ['waypoint', 'player', 'block']) if (query[k] !== undefined) q[k] = query[k]
  if (query.range !== undefined) q.range = parseInt(query.range)
  return q
}

// The nearest door or gate the bot sees now within 2 of its feet, or null.
function doorBeside () {
  const feet = bot.entity.position.floored()
  let best = null
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const dy of [0, 1]) {
    const p = feet.offset(dx, dy, dz)
    const b = bot.blockAt(p)
    if (!b || !isDoor(b.name) || !seenNow(p)) continue
    const d = Math.hypot(dx, dz)
    if (best && best.d <= d) continue
    const props = b.getProperties() || {}
    // A door is named by its lower half.
    best = { d, name: b.name, x: p.x, y: props.half === 'upper' ? p.y - 1 : p.y, z: p.z, open: !!props.open }
  }
  if (!best) return null
  const { d, ...door } = best
  return door
}

// What blocks a walk that found no way, from the cells round the feet and the first cells toward edge, r.cell or r.toward.
// Null when the bot sees nothing to name.
function wayHint (r, edge) {
  const me = bot.entity.position
  const feet = me.floored()
  const hints = []
  const door = doorBeside()
  if (door && door.open && !knownCell(pastDoor(door))) hints.push(`the way runs through the door at ${door.x},${door.y},${door.z}: gaze through it`)
  const iron = ironDoorAhead(edge || r.cell || r.toward)
  if (iron) hints.push(ironHint(iron))
  const goalY = (r.cell || r.toward || {}).y
  if (goalY == null || goalY >= feet.y + 2) {
    const ladder = findVisible(resolveBlockIds('ladder'), 16, 256).filter((v) => v.pos.y >= feet.y).sort((a, b) => a.dist - b.dist)[0]
    if (ladder) hints.push(`ladder at ${ladder.pos.x},${ladder.pos.y},${ladder.pos.z}: walk to it and climb it`)
  }
  const near = !edge || Math.hypot(edge.x + 0.5 - me.x, edge.y == null ? 0 : edge.y - me.y, edge.z + 0.5 - me.z) <= 6
  const lamp = near && darkEdge(edge || r.cell || r.toward)
  if (lamp) hints.push(`too dark for me past ${lamp.x},${lamp.y},${lamp.z}: a torch there would light the way`)
  return hints.length ? hints.join('. ') : null
}

function ironHint (door) {
  return `the iron_door at ${door.x},${door.y},${door.z} opens only by redstone: power it or pick another way`
}

// The lower half of the nearest closed iron door in lit sight within 6, nearer aim than the feet, whose panel crosses
// the walk toward aim.
function ironDoorAhead (aim) {
  if (!aim) return null
  const me = bot.entity.position
  const axis = Math.abs(aim.x - me.x) >= Math.abs(aim.z - me.z) ? 'x' : 'z'
  const to = { x: Math.floor(aim.x), y: aim.y == null ? null : Math.floor(aim.y), z: Math.floor(aim.z) }
  const toAim = (p) => Math.hypot(p.x - to.x, to.y == null ? 0 : p.y - to.y, p.z - to.z)
  const feet = toAim(me.floored())
  const door = findVisible(resolveBlockIds('iron_door'), 6, 256).sort((a, b) => a.dist - b.dist).find((v) => {
    const b = bot.blockAt(v.pos)
    const props = b?.getProperties() || {}
    return props.half === 'lower' && !props.open && panelAcross(b.name, props, axis) && toAim(v.pos) < feet
  })
  return door ? door.pos : null
}

// The cell past door on its passage axis, on the far side from the feet.
function pastDoor (door) {
  const at = new Vec3(door.x, door.y, door.z)
  const props = bot.blockAt(seenNow(at) ? at : at.offset(0, 1, 0)).getProperties()
  // A side is open unless the bot sees it blocked now.
  const open = (dx, dz) => [0, 1].every((dy) => {
    const p = at.offset(dx, dy, dz)
    const b = bot.blockAt(p)
    return !(seenNow(p) && b && b.boundingBox !== 'empty')
  })
  const { side } = doorCrossing(props, at, bot.entity.position, open)
  return at.offset(-side[0], 0, -side[1])
}

// The torch cell short of the dark cell nearest aim, among the cells round the feet and the first 6 toward aim, or null.
// With an aim, only cells nearer it than the feet count.
function darkEdge (aim) {
  const me = bot.entity.position
  const feet = me.floored()
  const eye = me.offset(0, 1.62, 0)
  const columns = []
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) columns.push([feet.x + dx, feet.z + dz])
  const to = aim && { x: Math.floor(aim.x), y: aim.y == null ? null : Math.floor(aim.y), z: Math.floor(aim.z) }
  const len = to ? Math.hypot(to.x + 0.5 - me.x, to.z + 0.5 - me.z) : 0
  for (let i = 1; i <= 6 && len >= 1; i++) {
    columns.push([Math.floor(me.x + (to.x + 0.5 - me.x) * i / len), Math.floor(me.z + (to.z + 0.5 - me.z) * i / len)])
  }
  const toAim = (p) => Math.hypot(p.x - to.x, to.y == null ? 0 : p.y - to.y, p.z - to.z)
  const tried = new Set()
  let best = null
  for (const [x, z] of columns) for (let dy = -1; dy <= 2; dy++) {
    const c = new Vec3(x, feet.y + dy, z)
    if (tried.has(c.toString())) continue
    tried.add(c.toString())
    if (knownCell(c) || bodyTouches(c)) continue
    const d = to ? toAim(c) : c.distanceTo(feet)
    if ((to && d >= toAim(feet)) || (best && best.d <= d)) continue
    const lamp = lampBefore(eye, c)
    if (lamp) best = { d, lamp }
  }
  return best && best.lamp
}

// The last cell on the line from the eye to dark cell c where a torch can stand, null when a cell short of c is unknown or
// the line is blocked.
function lampBefore (eye, c) {
  const centre = c.offset(0.5, 0.5, 0.5)
  const way = []
  const unknown = gridWalk(eye, centre, (cell) => {
    if (cell.equals(c)) return false
    way.push(cell)
    return !(knownCell(cell) || bodyTouches(cell))
  })
  if (unknown || !lineCell(eye, centre, c, true)) return null
  return way.reverse().find((p) => holdsTorch(p)) || null
}

// An air cell the bot sees now and the body is clear of, with a full block it sees now below or beside it.
function holdsTorch (p) {
  if (!seenNow(p) || entityInCell(p, [bot.entity])) return false
  const b = bot.blockAt(p)
  if (!b || (b.name !== 'air' && b.name !== 'cave_air')) return false
  return [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => {
    const n = p.offset(dx, dy, dz)
    const b = seenNow(n) && bot.blockAt(n)
    if (!b) return false
    // A torch's support goes by the version's boxes, not the server's collision boxes.
    const shapes = bot.registry.blocks[b.type]?.dataShapes ?? b.shapes
    return shapes.length === 1 && shapes[0].join() === '0,0,0,1,1,1'
  })
}

// The block whose collision box the body is inside by more than 1e-3 on every axis, or null.
function insideBlock () {
  // A sleeper's standing box reaches 0.2 into the block past the bed's head (1.7.10).
  if (shared.bed) return null
  const p = bot.entity.position
  const lo = [p.x - 0.3, p.y, p.z - 0.3]
  const hi = [p.x + 0.3, p.y + 1.8, p.z + 0.3]
  // A wall or fence below reaches 1.5 up.
  for (let x = Math.floor(lo[0]); x <= Math.floor(hi[0]); x++) for (let y = Math.floor(lo[1]) - 1; y <= Math.floor(hi[1]); y++) for (let z = Math.floor(lo[2]); z <= Math.floor(hi[2]); z++) {
    const c = new Vec3(x, y, z)
    if (!(bodyTouches(c) || seenNow(c))) continue
    const b = bot.blockAt(c)
    if (!b) continue
    const at = [x, y, z]
    const inside = (s) => [0, 1, 2].every((i) => Math.min(hi[i], at[i] + s[i + 3]) - Math.max(lo[i], at[i] + s[i]) > 1e-3)
    if (b.shapes.some(inside)) return { name: b.name, x, y, z }
  }
  return null
}

// insideBlock's full block when the feet sit at most 0.15 into it (1/16 plus a gravity tick) and the body fits dry on top, else null.
function wedgeBlock () {
  const e = bot.entity
  const p = e.position
  const top = Math.floor(p.y) + 1
  if (top - p.y > 0.15 || e.isInWater || e.isInLava) return null
  const at = insideBlock()
  const b = at && at.y === top - 1 && bot.blockAt(new Vec3(at.x, at.y, at.z))
  if (!b || b.shapes.length !== 1 || b.shapes[0].join() !== '0,0,0,1,1,1') return null
  const lo = [p.x - 0.3, top, p.z - 0.3]
  const hi = [p.x + 0.3, top + 1.8, p.z + 0.3]
  for (let x = Math.floor(lo[0]); x <= Math.floor(hi[0]); x++) for (let y = top; y <= Math.floor(hi[1]); y++) for (let z = Math.floor(lo[2]); z <= Math.floor(hi[2]); z++) {
    const n = bot.blockAt(new Vec3(x, y, z))
    const c = [x, y, z]
    const overlaps = (s) => [0, 1, 2].every((i) => Math.min(hi[i], c[i] + s[i + 3]) - Math.max(lo[i], c[i] + s[i]) > 1e-3)
    if (!n || /water|lava/.test(n.name) || n.shapes.some(overlaps)) return null
  }
  return at
}

// Stands the body on top of wedgeBlock's block, which prismarine-physics never does.
function liftWedge () {
  const at = wedgeBlock()
  if (!at) return
  const e = bot.entity
  const from = e.position.y
  e.position.y = at.y + 1
  e.velocity.y = 0
  e.onGround = true
  const key = `${at.x},${at.y},${at.z}`
  const now = Date.now()
  if (!lastLift || lastLift.key !== key || now - lastLift.at > 5000) console.log(`[wedge] lifted onto the ${at.name} at ${key} from y ${from.toFixed(4)}`)
  lastLift = { key, at: now }
}

// Shared STEP primitive — physics-walk the bot one cell instead of asking the pathfinder to plan
// it. Under canDig=false the pathfinder REFUSES the tight 1-block move into a just-carved mining
// cell (stalls "Path was stopped before"): climbing a 1-wide step, dropping into a descend cell, or
// advancing a fresh tunnel face. So we face the target and hold forward (+ jump when climbing),
// polling until the bot is actually in the cell and grounded. The undug wall beyond stops overshoot.
// climbing=true → ascending (mount +1); false → level/descending (walk or fall into the cell).
async function nudgeInto (target, climbing, timeoutMs = 3000, route = null) {
  // A bunker build owns the control states, also one that began mid-nudge.
  const cut = () => (route ? routeEnd(route) : bunker.building)
  if (cut()) return false
  const Vec3 = require('vec3').Vec3
  try {
    await bot.lookAt(new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5), true)
    if (cut()) return false
    bot.setControlState('forward', true)
    if (climbing) bot.setControlState('jump', true)
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs && !cut()) {
      await new Promise(r => setTimeout(r, 60))
      const p = bot.entity.position.floored()
      const yOk = climbing ? p.y >= target.y : p.y <= target.y
      // cut power the moment we ENTER the target column — do NOT wait for onGround with controls
      // held: a held jump keeps the bot airborne at poll time, so it blows straight through the
      // cell and sprints on (the 07-11 open-terrain overshoot to x-35). Settle+verify AFTER.
      if (p.x === target.x && p.z === target.z && yOk) break
    }
  } finally {
    if (!bunker.building) {
      bot.setControlState('forward', false)
      // A drown rescue keeps its jump.
      if (Date.now() >= swimUpUntil) bot.setControlState('jump', false)
    }
  }
  if (route && routeEnd(route)) return false
  await new Promise(r => setTimeout(r, 250))   // let physics settle (land + shed momentum), then verify
  const p = bot.entity.position.floored()
  return (p.x === target.x && p.z === target.z && Math.abs(p.y - target.y) <= 1)
}

// "you gotta commit that one straight ahead block walk before turning when going through." The pathfinder cuts doorways diagonally and clips the jamb.
// Null when it found no door or was cut off, else the door and whether the body got through, with why not.
// A double door is crossed by its open leaf, else by the nearer leaf it can click, then the other.
async function doorwayCommit (route = null) {
  const cut = () => (route ? routeEnd(route) : bunker.building)
  if (cut()) return null
  const me = bot.entity.position.floored()
  const isLeaf = (b) => !!b && isDoor(b.name) && (b.getProperties() || {}).half !== 'upper' && seenNow(b.position)
  const ids = Object.values(shared.mcData.blocksByName).filter(b => isDoor(b.name)).map(b => b.id)
  const found = bot.findBlocks({ matching: ids, maxDistance: 4, count: 8 })
    .map(p => bot.blockAt(p)).filter(isLeaf)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0]
  if (!found) return null
  const props = found.getProperties() || {}
  const top = found.position.offset(0, 1, 0)
  const upper = seenNow(top) && bot.blockAt(top)
  const hinge = upper && isDoor(upper.name) ? (upper.getProperties() || {}).hinge : undefined
  const partner = partnerLeaf(props, hinge).map(([dx, dz]) => bot.blockAt(found.position.offset(dx, 0, dz)))
    .find(b => isLeaf(b) && (b.getProperties() || {}).facing === props.facing)
  const leafOf = (b) => {
    const D = b.position
    const walkable = (dx, dz) => [0, 1].every(dy => {
      const p = D.offset(dx, dy, dz)
      const n = bot.blockAt(p)
      return !!n && !!planKnown(p) && n.boundingBox === 'empty'
    })
    const { axis, side } = doorCrossing(b.getProperties() || {}, D, bot.entity.position, walkable)
    const from = { '1,0': 'east', '-1,0': 'west', '0,1': 'south', '0,-1': 'north' }[side.join()]
    return { D, name: b.name, axis, from, nearC: D.offset(side[0], 0, side[1]), farC: D.offset(-side[0], 0, -side[1]) }
  }
  const leaves = [found, partner].filter(Boolean).map(leafOf)
  const doorOf = (leaf) => ({ name: leaf.name, x: leaf.D.x, y: leaf.D.y, z: leaf.D.z })
  const failed = (leaf, why) => { console.log(`[doorway] ${leaf.name} ${why}`); return { door: doorOf(leaf), through: false, why } }
  const across = (leaf) => { const b = bot.blockAt(leaf.D); return !!b && isDoor(b.name) && panelAcross(b.name, b.getProperties() || {}, leaf.axis) }
  // Open leaves first, then the closed ones it may click, nearer first. A closed iron leaf opens only by redstone.
  const order = (list) => list.filter(l => l.name !== 'iron_door' || !across(l)).sort((a, b) => across(a) - across(b) || a.D.distanceTo(me) - b.D.distanceTo(me))
  const unpressedPlate = (feet) => {
    const b = bot.blockAt(feet)
    if (!b || !b.name.endsWith('_pressure_plate')) return false
    const p = b.getProperties() || {}
    // A weighted plate reports power as a string.
    return !(p.powered === true || Number(p.power) > 0)
  }
  const toggle = async (leaf) => {
    if (leaf.name === 'iron_door') return
    try { await bot.activateBlock(bot.blockAt(leaf.D)) } catch (e) { console.log('[doorway] activate failed: ' + e.message) }
    await bot.waitForTicks(3)
  }
  const TRIES = 2
  // Each leaf given up, with why.
  const done = []
  const untried = () => leaves.filter(l => !done.some(d => d.leaf === l))
  let repicked = false
  // Null when cut off, else { through }, { why } or { other }, an open leaf to take instead.
  const cross = async (leaf) => {
    const { D, nearC, farC, from, axis } = leaf
    const p = bot.blockAt(D).getProperties() || {}
    console.log(`[doorway] commit via ${leaf.name} at ${D} facing=${p.facing} half=${p.half} hinge=${p.hinge} open=${p.open} axis=${axis} near=${nearC} far=${farC} partner=${partner ? partner.position : 'none'}`)
    for (let tries = 1; tries <= TRIES; tries++) {
      const p0 = bot.entity.position.floored()
      if (p0.x !== nearC.x || p0.z !== nearC.z) {
        const goal = new goals.GoalBlock(nearC.x, nearC.y, nearC.z)
        const how = route ? await walkOnce(goal, route, 4500) : await walkAttempt(bot, goal, { stallMs: 4500, thinkTimeout: bot.pathfinder.thinkTimeout })
        if (cut() || how === 'changed') return null
        if (bot.pathfinder.goal === goal) stopPath()
        const at = bot.entity.position.floored()
        if (at.x !== nearC.x || at.z !== nearC.z) return { why: `could not be reached on its ${from} side (${how})` }
      }
      const feet = bot.entity.position.floored()
      for (let t = 0; unpressedPlate(feet) && t < PLATE_WAIT_TICKS && !cut(); t++) await bot.waitForTicks(1)
      if (cut()) return null
      // A plate can open the other leaf during the wait.
      if (!repicked && across(leaf)) {
        const other = order(untried().filter(l => l !== leaf))[0]
        if (other && !across(other)) return { other }
      }
      // The server and this client can disagree on whether the door is open.
      if (tries > 1) await toggle(leaf)
      if (across(leaf)) {
        // A plate or another player can open the door during the turn.
        await bot.lookAt(D.offset(0.5, 0.5, 0.5))
        if (across(leaf)) await toggle(leaf)
      }
      console.log(`[doorway] panel across=${across(leaf)} shapes=${JSON.stringify((bot.blockAt(D) || {}).shapes)}`)
      if (across(leaf)) return { why: leaf.name === 'iron_door' ? 'opens only by redstone' : 'stayed shut' }
      if (cut()) return null
      if (!await nudgeInto(D, false, 3000, route)) {
        if (cut()) return null
        console.log(`[doorway] stuck entering the threshold, try ${tries}`)
        continue
      }
      if (cut()) return null
      if (!await nudgeInto(farC, false, 3000, route)) {
        if (cut()) return null
        console.log(`[doorway] crossed the door cell but not beyond, try ${tries}`)
        continue
      }
      console.log('[doorway] through clean')
      return { through: true }
    }
    return { why: `did not let me through from the ${from} after ${TRIES} tries` }
  }
  let leaf = order(leaves)[0]
  if (!leaf) return failed(leaves[0], 'opens only by redstone')
  // A leaf left open while the body tries its partner stays open until the drill ends.
  const held = []
  try {
    while (leaf) {
      const out = await cross(leaf)
      if (!out) return null
      if (out.through) return { door: doorOf(leaf), through: true }
      if (out.other) {
        repicked = true
        leaf = out.other
        continue
      }
      done.push({ leaf, why: out.why })
      const next = order(untried())[0]
      const pending = next && PENDING_DOORS.find(d => d.pos.equals(leaf.D))
      if (pending) {
        pending.held = true
        held.push(pending)
      }
      leaf = next
    }
  } finally {
    for (const d of held) d.held = false
  }
  const [first, second] = done
  const { x, y, z } = second ? second.leaf.D : {}
  return failed(first.leaf, second ? `${first.why}, its partner at ${x},${y},${z} too` : first.why)
}

function createLegs (ctx) {
  Object.assign(ctx, { navPlaced, collectSafely, digLedger, collectLock, collectBusy, stopCollect, COLLECT_STALL_MS, COLLECT_BUDGET_MS, watchScope, watchedWork, watchGoto, pastUnstuck, walkGaveUp, abandonCollect, PLAN_KNOWN, planKnown, knownMoves, trampleGoal, offFarmland, legs, takeLegs, airPrecheck, blockWalkClosed, PENDING_DOORS, isManneredDoor, closeDoorsBehind, hasLegalMove, safeStop, stopPath, freezeBody, swimUp, holdAfloat, skipPassedNodes, sprintTick, beforePathfinder, afterPathfinder, standsAtWaypoint, WALK_HINTS, WALK_FAILED, walkReply, oreSight, walkRoute, namedStop, routeEnd, pause, walkOnce, planPath, refuseTowardFuse, stagedGoto, gotoQuery, doorBeside, wayHint, insideBlock, wedgeBlock, nudgeInto, doorwayCommit })
}

function bindLegs (ctx) {
  ({ bot, shared, seenNow, ck, knownCell, shapeNear, snowFloor, yieldJob, floodPassable, airFlood, emitEvent, bodyTouches, reflexes, waypoints, playerEntity, playerCrumbs, entityPerceptible, nametagVisible, nearestVisible, findVisible, resolveBlockIds, blockRefusal, cellKnown, round, compass, bunker, gridWalk, lineCell, oreIds, holdCollectTool, digToolFor, nearHostiles, safeFood, eatFood, jobs, pouring, litFuse, fuseRefusal, seenWorld } = ctx)
}

module.exports = { createLegs, bindLegs, wirePlanKnownReset, wireGateManners, wireLivePath, wirePathfinderTicks, wirePathLog }
