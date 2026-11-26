'use strict'
// The block search behind find, on real 1.21.11 chunks, against mineflayer's findBlocks.
const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const { Vec3 } = require('vec3')
const { Movements, goals } = require('mineflayer-pathfinder')
const { botConstant, loadBotFunctions, walkingBody } = require('./helpers')
const { panelAcross } = require('../lib/doors')
const { GRAVESTONE } = require('../lib/server-overrides')
const registry = require('prismarine-registry')('1.21.11')
const Chunk = require('prismarine-chunk')(registry)
const World = require('prismarine-world')(registry)
const loadBlock = require('prismarine-block')
const injectBlocks = require('mineflayer/lib/plugins/blocks')
const rules = require('../lib/combat-rules')

const ck = (x, y, z) => x + ',' + y + ',' + z
const state = (name) => registry.blocksByName[name].defaultState
const ID = (name) => registry.blocksByName[name].id
const BODY = new Vec3(0.5, 64, 0.5)

// A bot with mineflayer's block plugin over the chunks columns(set, column) fills.
function realBot (columns) {
  const bot = Object.assign(new EventEmitter(), {
    registry,
    _client: new EventEmitter(),
    supportFeature: registry.supportFeature,
    game: { minY: -64, height: 384, dimension: 'overworld' },
    entity: { position: BODY },
    time: { timeOfDay: 6000 }
  })
  injectBlocks(bot, { version: '1.21.11' })
  bot.world = new World(null).sync
  const made = new Map()
  const column = (x, z) => {
    const k = (x >> 4) + ',' + (z >> 4)
    if (!made.has(k)) made.set(k, new Chunk({ minY: -64, worldHeight: 384 }))
    return made.get(k)
  }
  columns((x, y, z, name) => column(x, z).setBlockStateId({ x: x & 15, y, z: z & 15 }, state(name)), column)
  for (const [k, c] of made) bot.world.setColumn(...k.split(',').map(Number), c)
  return bot
}

function sight (bot, names, env = {}) {
  return loadBotFunctions(names, {
    bot,
    Vec3,
    loadBlock,
    STATE_CLEAR: new WeakMap(),
    GROUND_TOP: new Map(),
    ESTIMATED_LIGHT: new Map(),
    GRAVESTONE,
    LEGACY_1710: false,
    ...env
  })
}

function random (seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Columns -2 to 2 each way: stone to y 47, random caves, ores, lava and see-through blocks from y 48 to 95, air above,
// a room around the body, a section of coal_ore alone at y 32 to 47 in column -1,-1 and a section of 300 state ids
// at y 80 to 95 in column 1,1.
function generated (seed) {
  const rnd = random(seed)
  const kinds = [[0.4, 'air'], [0.44, 'coal_ore'], [0.46, 'iron_ore'], [0.47, 'lava'], [0.48, 'glass'], [0.49, 'oak_leaves'], [0.5, 'oak_fence'], [1, 'stone']]
  return realBot((set, column) => {
    for (let cx = -2; cx <= 2; cx++) {
      for (let cz = -2; cz <= 2; cz++) {
        const c = column(cx * 16, cz * 16)
        for (let i = 0; i < 7; i++) c.sections[i] = new Chunk.section({ singleValue: state('stone'), maxBitsPerBlock: c.maxBitsPerBlock })
        for (let y = 48; y < 96; y++) {
          for (let z = cz * 16; z < cz * 16 + 16; z++) {
            for (let x = cx * 16; x < cx * 16 + 16; x++) {
              const r = rnd()
              set(x, y, z, kinds.find(([p]) => r < p)[1])
            }
          }
        }
      }
    }
    for (let x = -1; x <= 1; x++) for (let y = 64; y <= 66; y++) for (let z = -1; z <= 1; z++) set(x, y, z, 'air')
    const coal = column(-16, -16)
    coal.sections[6] = new Chunk.section({ singleValue: state('coal_ore'), maxBitsPerBlock: coal.maxBitsPerBlock })
    const mixed = column(16, 16)
    for (let k = 0; k < 300; k++) mixed.setBlockStateId({ x: k & 15, y: 80 + (k >> 8), z: (k >> 4) & 15 }, 1000 + k)
  })
}

// findBlocks searches the sections within steps(maxDistance) of sectionOf(point).
const sectionOf = (p) => [Math.floor(p.x / 16), Math.floor(p.y / 16), Math.floor(p.z / 16)]
const steps = (maxDistance) => Math.ceil((maxDistance + 8) / 16)

test('the search returns the cells findBlocks finds that show a face to sight, nearest the eye first, plus those of the sections findBlocks never reaches', () => {
  for (const seed of [1, 2, 3, 4]) {
    const bot = generated(seed)
    const s = sight(bot, ['nearestCells', 'floodPassable', 'isFence', 'isLeaves', 'eyeDist'])
    const mixed = bot.world.getColumn(1, 1).sections[9]
    assert.ok(!mixed.palette && !('value' in mixed.data), 'control: a section without a palette')
    assert.ok('value' in bot.world.getColumn(-1, -1).sections[6].data, 'control: a section of one state')
    const faced = (p) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => {
      const n = bot.blockAt(p.offset(dx, dy, dz))
      return s.floodPassable(n) || s.isFence(n) || s.isLeaves(n)
    })
    const coal = ID('coal_ore')
    const cases = [
      { ids: [coal, ID('iron_ore')], maxDist: 24 },
      { ids: [coal], maxDist: 12, point: new Vec3(20.5, 70, -12.5) },
      { ids: (b) => b.type === coal && (!b.position || ((b.position.x ^ b.position.z) & 1) === 0), maxDist: 24 },
      { ids: [ID('lava'), ID('glass')], maxDist: 30 }
    ]
    for (const { ids, maxDist, point = BODY } of cases) {
      const label = `seed ${seed}, ${typeof ids === 'function' ? 'a matcher' : ids.join('+')} within ${maxDist} of ${point}`
      const range = maxDist + BODY.distanceTo(point)
      // findBlocks tries a palette state, which has no position, before the cells holding it.
      const near = (b) => (Array.isArray(ids) ? !!b && ids.includes(b.type) : ids(b)) && (!b?.position || b.position.distanceTo(point.floored()) <= maxDist)
      const matching = point === BODY ? ids : near
      const expected = bot.findBlocks({ matching, maxDistance: range, count: Infinity }).filter(faced)
      const found = []
      s.nearestCells(ids, point, maxDist, range, Infinity, (p) => { found.push(p) })
      const key = (p) => ck(p.x, p.y, p.z)
      const keys = new Set(found.map(key))
      assert.ok(expected.length > 0 && found.length < 4096, `control: ${expected.length} cells, ${found.length} found, ${label}`)
      assert.strictEqual(keys.size, found.length, `no cell twice, ${label}`)
      assert.deepStrictEqual(expected.map(key).filter((k) => !keys.has(k)), [], `every findBlocks cell, ${label}`)
      const from = sectionOf(BODY)
      const unreached = (p) => sectionOf(p).reduce((sum, v, i) => sum + Math.abs(v - from[i]), 0) > steps(range)
      const known = new Set(expected.map(key))
      assert.deepStrictEqual(found.filter((p) => !known.has(key(p)) && !unreached(p)).map(key), [], `no cell findBlocks passes over, ${label}`)
      const dists = found.map((p) => s.eyeDist(p))
      assert.ok(dists.every((d, i) => i === 0 || d >= dists[i - 1]), `nearest the eye first, ${label}`)
    }
  }
})

test('a search stopped by the cap names only cells nearer the eye than every cell it left unscanned', () => {
  for (const seed of [1, 2]) {
    const bot = generated(seed)
    const s = sight(bot, ['nearestCells', 'eyeDist'])
    const ids = [ID('coal_ore'), ID('iron_ore')]
    const all = []
    s.nearestCells(ids, BODY, 24, 24, Infinity, (p) => { all.push(p) })
    for (const cap of [768, 1536]) {
      const label = `seed ${seed}, cap ${cap}`
      const cut = []
      s.nearestCells(ids, BODY, 24, 24, Infinity, (p) => { cut.push(p) }, cap)
      assert.ok(cut.length > 0 && cut.length < all.length, `control: ${cut.length} of ${all.length} cells, ${label}`)
      const dists = (cells) => cells.map((p) => s.eyeDist(p))
      assert.deepStrictEqual(dists(cut), dists(all).slice(0, cut.length), `the nearest cells, ${label}`)
    }
  }
})

test('find names lava in sight beside the body before lava farther out in sections findBlocks reaches first', () => {
  // A stone-roofed room, a section of lava east of it, and lava at -3,64,-2 in a nook two sections from the body's.
  const bot = realBot((set) => {
    for (let x = -16; x < 48; x++) for (let y = 60; y < 80; y++) for (let z = -16; z < 32; z++) set(x, y, z, 'stone')
    for (let x = 0; x < 16; x++) for (let y = 64; y <= 66; y++) for (let z = 0; z < 16; z++) set(x, y, z, 'air')
    for (let x = -4; x <= 0; x++) for (let y = 64; y <= 66; y++) for (let z = -3; z <= 0; z++) set(x, y, z, 'air')
    for (let x = 16; x < 32; x++) for (let y = 64; y < 80; y++) for (let z = 0; z < 16; z++) set(x, y, z, 'lava')
    set(-3, 64, -2, 'lava')
  })
  const { findVisible } = sight(bot, ['findVisible'])
  assert.deepStrictEqual(Array.from(findVisible([ID('lava')], 64, 2), (v) => [v.pos.x, v.pos.y, v.pos.z]), [[-3, 64, -2], [16, 65, 0]])
})

// Coal at 40,64,0, plus, when crowded, a layer of coal at every even y in the eight sections around the body.
const coalRig = (crowded) => realBot((set) => {
  set(40, 64, 0, 'coal_ore')
  if (crowded) for (let x = -16; x < 16; x++) for (let y = 48; y < 80; y += 2) for (let z = -16; z < 16; z++) set(x, y, z, 'coal_ore')
})

test('the search stops once 4096 cells wait their turn, and says it stopped', () => {
  const search = (crowded) => {
    const keys = new Set()
    const stopped = sight(coalRig(crowded), ['nearestCells']).nearestCells([ID('coal_ore')], BODY, 64, 64, Infinity, (p) => { keys.add(ck(p.x, p.y, p.z)) })
    return { keys, stopped }
  }
  const alone = search(false)
  assert.ok(alone.keys.has('40,64,0') && alone.stopped === false, 'control: the coal alone')
  const crowd = search(true)
  assert.strictEqual(crowd.stopped, true)
  assert.ok(crowd.keys.size < 4096, `${crowd.keys.size} cells`)
  assert.strictEqual(crowd.keys.has('40,64,0'), false)
})

test('findVisible marks its result partial when the search stops at the cap', () => {
  // A clock that stands still keeps the search budget from running out.
  const found = (crowded) => sight(coalRig(crowded), ['findVisible'], { Date: { now: () => 0 } }).findVisible([ID('coal_ore')], 64, 100000)
  assert.strictEqual(Object.hasOwn(found(false), 'partial'), false, 'control: a search that ends')
  assert.strictEqual(found(true).partial, true)
})

test('the search visits the same cells in the same order for a matcher as for its ids, and never asks the matcher about a buried cell', () => {
  for (const seed of [1, 2]) {
    const bot = generated(seed)
    const s = sight(bot, ['nearestCells', 'floodPassable', 'isFence', 'isLeaves'])
    const faced = (p) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => {
      const n = bot.blockAt(p.offset(dx, dy, dz))
      return s.floodPassable(n) || s.isFence(n) || s.isLeaves(n)
    })
    const ids = [ID('coal_ore'), ID('iron_ore')]
    const buried = []
    const matcher = (b) => {
      if (b?.position && !faced(b.position)) buried.push(ck(b.position.x, b.position.y, b.position.z))
      return !!b && ids.includes(b.type)
    }
    const visits = (matching) => {
      const found = []
      s.nearestCells(matching, BODY, 24, 24, Infinity, (p) => { found.push(ck(p.x, p.y, p.z)) })
      return found
    }
    const byIds = visits(ids)
    assert.ok(byIds.length > 0, `control: ${byIds.length} cells, seed ${seed}`)
    assert.deepStrictEqual(visits(matcher), byIds, `seed ${seed}`)
    assert.deepStrictEqual(buried, [], `seed ${seed}`)
  }
})

// A clock that stands still, so the scan never reaches its deadline.
const veins = (bot, env = {}) => sight(bot, ['veinScan'], { shared: { mcData: registry }, VEIN_SENSE_R: botConstant('VEIN_SENSE_R'), VEIN_SCAN_MS: botConstant('VEIN_SCAN_MS'), Date: { now: () => 0 }, ...env }).veinScan()

test('the veins name iron in lit sight past 1000 coal sealed in stone nearer the body', () => {
  const bot = realBot((set) => {
    for (let x = -6; x <= 5; x++) {
      for (let y = 51; y <= 62; y++) {
        for (let z = -6; z <= 5; z++) set(x, y, z, [x, z].some((v) => v === -6 || v === 5) || y === 51 || y === 62 ? 'stone' : 'coal_ore')
      }
    }
    set(18, 64, 0, 'iron_ore')
  })
  assert.strictEqual(veins(bot), 'iron E ~18')
})

test('the veins check the sight of only the nearest ore of a kind the eye sees', () => {
  const bot = realBot((set) => {
    set(4, 64, 0, 'coal_ore')
    set(0, 64, 7, 'coal_ore')
  })
  const { seesLit } = sight(bot, ['seesLit'])
  const checked = []
  const scene = veins(bot, { seesLit: (p, r) => { checked.push(ck(p.x, p.y, p.z)); return seesLit(p, r) } })
  assert.strictEqual(scene, 'coal E ~4')
  assert.deepStrictEqual(checked, ['4,64,0'])
})

test('the veins past their deadline name the kinds found so far', () => {
  const bot = realBot((set) => {
    set(4, 64, 0, 'coal_ore')
    set(0, 64, 7, 'iron_ore')
  })
  assert.strictEqual(veins(bot), 'coal E ~4, iron S ~7', 'control: both in sight')
  const { seesLit } = sight(bot, ['seesLit'])
  // The clock jumps past the deadline once the first ore in sight is found.
  let late = false
  const scene = veins(bot, {
    Date: { now: () => late ? 1000 : 0 },
    seesLit: (p, r) => { late = seesLit(p, r); return late }
  })
  assert.strictEqual(scene, 'coal E ~4')
})

const Block = loadBlock(registry)
const SLAB = ['stone_slab', { type: 'bottom', waterlogged: false }]
const TOP_SLAB = ['stone_slab', { type: 'top', waterlogged: false }]
const FURNACE = ['furnace', { facing: 'east', lit: false }]
const FURNACE_AT = new Vec3(-1, 64, 0)
// A furnace in the room's west wall with a bottom slab on the floor in front of it.
const SLAB_FRONT = { '-1,64,0': FURNACE, '0,64,0': SLAB }

// A stone room with air at x 0 to 10, y 64 to 66, z -2 to 2 lit to `light`, and cells given as 'x,y,z' -> [name, properties, block light].
function stoneRoom (cells, [x, y] = [8, 64], light = 15) {
  const bot = realBot((set, column) => {
    const put = (px, py, pz, stateId, l) => {
      const pos = { x: px & 15, y: py, z: pz & 15 }
      column(px, pz).setBlockStateId(pos, stateId)
      column(px, pz).setBlockLight(pos, l)
    }
    for (let px = -4; px <= 12; px++) {
      for (let py = 60; py <= 70; py++) {
        for (let pz = -4; pz <= 4; pz++) {
          const room = px >= 0 && px <= 10 && py >= 64 && py <= 66 && Math.abs(pz) <= 2
          put(px, py, pz, state(room ? 'air' : 'stone'), room ? light : 0)
        }
      }
    }
    for (const [k, [name, props = {}, l = 0]] of Object.entries(cells)) put(...k.split(',').map(Number), Block.fromProperties(name, props, 0).stateId, l)
  })
  bot.entity.position = new Vec3(x + 0.5, y, 0.5)
  return bot
}
// Defaults to 1.7.10, whose slab cells hold light 0 as stoneRoom places them.
const seen = (bot, p = FURNACE_AT, legacy = true) => sight(bot, ['seesLit'], { LEGACY_1710: legacy }).seesLit(p, 64)
const editBlocks = (bot, edit) => {
  const base = bot.blockAt
  bot.blockAt = (p, extra) => {
    const b = base(p, extra)
    if (b) edit(b)
    return b
  }
  return bot
}

test('a furnace in a wall shows over a bottom slab in front of it, from across the lit room and from beside the slab', () => {
  for (const x of [8, 2]) assert.strictEqual(seen(stoneRoom(SLAB_FRONT, [x, 64])), true, `${x} out`)
})

test('find names a furnace behind a bottom slab', () => {
  const { findVisible } = sight(stoneRoom(SLAB_FRONT), ['findVisible'], { Date: { now: () => 0 }, LEGACY_1710: true })
  assert.deepStrictEqual(Array.from(findVisible([ID('furnace')], 16, 1), ({ pos }) => [pos.x, pos.y, pos.z]), [[-1, 64, 0]])
})

test('a furnace shows from the side under a top slab in front of it', () => {
  assert.strictEqual(seen(stoneRoom({ '-1,65,0': FURNACE, '0,65,0': TOP_SLAB }), new Vec3(-1, 65, 0)), true)
})

test('a swing over a bottom slab reaches a chicken behind it', () => {
  const { inMeleeReach } = sight(stoneRoom({ '1,64,0': SLAB }, [0, 64]), ['inMeleeReach'], { shared: {}, SWING_REACH: rules.SWING_REACH })
  assert.strictEqual(inMeleeReach({ name: 'chicken', width: 0.4, height: 0.7, position: new Vec3(2.5, 64, 0.5) }), true)
})

test('a swing never passes iron bars, also when the body knows them only by their outline', () => {
  const bars = ['iron_bars', { east: false, west: false, north: false, south: false, waterlogged: false }]
  const bot = stoneRoom({ '1,64,0': bars, '1,65,0': bars }, [0, 64])
  const { inMeleeReach, shapeBlock } = sight(bot, ['inMeleeReach', 'shapeBlock'], { shared: {}, SWING_REACH: rules.SWING_REACH })
  const outline = (p) => {
    const b = bot.blockAt(p)
    return b.name === 'iron_bars' ? shapeBlock(b, 'solid') : b
  }
  const chicken = { name: 'chicken', width: 0.4, height: 0.7, position: new Vec3(2.5, 64, 0.9) }
  assert.deepStrictEqual([inMeleeReach(chicken), inMeleeReach(chicken, undefined, undefined, outline)], [false, false])
})

test('a furnace behind a double slab stays unseen', () => {
  assert.strictEqual(seen(stoneRoom({ '-1,64,0': FURNACE, '0,64,0': ['stone_slab', { type: 'double', waterlogged: false }] })), false)
})

test('ore in the floor under a bottom slab or a closed trapdoor laid on it stays unseen', () => {
  const trapdoor = ['oak_trapdoor', { facing: 'east', half: 'bottom', open: false, powered: false, waterlogged: false }]
  for (const [name, cover] of [['bottom slab', SLAB], ['closed trapdoor', trapdoor]]) {
    for (const x of [8, 2]) {
      const bot = stoneRoom({ '5,63,0': ['coal_ore'], '5,64,0': cover }, [x, 64])
      assert.strictEqual(seen(bot, new Vec3(5, 63, 0)), false, `${name}, ${x} out`)
    }
  }
})

test('ore under a floor of bottom slabs stays unseen from the body standing on them', () => {
  const floor = { '3,62,0': ['coal_ore'] }
  for (let x = 0; x <= 10; x++) for (let z = -2; z <= 2; z++) floor[ck(x, 63, z)] = SLAB
  assert.strictEqual(seen(stoneRoom(floor, [1, 63.5]), new Vec3(3, 62, 0)), false)
})

test('ore behind a cell of lava stays unseen', () => {
  assert.strictEqual(seen(stoneRoom({ '-1,64,0': ['coal_ore'], '0,64,0': ['lava', { level: 0 }] })), false)
})

test('a furnace behind a bottom slab in a dark room stays unseen from across it', () => {
  assert.strictEqual(seen(stoneRoom(SLAB_FRONT, [8, 64], 0)), false)
})

test('a furnace at the end of a slit over two bottom slabs shows only by the light of the slab before it', () => {
  // Stone around the slit at x 0 and 1, y 65, and a lit pocket behind the furnace.
  const cells = { '-1,65,0': FURNACE, '-2,65,0': ['air', {}, 15] }
  for (const x of [0, 1]) {
    for (let y = 64; y <= 66; y++) for (let z = -2; z <= 2; z++) cells[ck(x, y, z)] = ['stone']
    cells[ck(x, 65, 0)] = SLAB
  }
  assert.strictEqual(seen(stoneRoom(cells), new Vec3(-1, 65, 0)), false)
})

test('a block with no listed boxes, a closed door, a glass pane, iron bars or a grave in the line hides a furnace behind a slab', () => {
  const door = (half) => ['oak_door', { facing: 'east', half, hinge: 'left', open: false, powered: false }]
  const post = (name) => [name, { east: false, west: false, north: false, south: false, waterlogged: false }]
  const unboxed = (b) => { if (b.position.equals(new Vec3(1, 64, 0))) b.shapes = undefined }
  const graves = (b) => { if (b.name === 'end_rod') b.name = GRAVESTONE }
  for (const [what, cells, edit] of [
    ['no listed boxes', { '1,64,0': SLAB }, unboxed],
    ['closed door', { '1,64,0': door('lower'), '1,65,0': door('upper') }],
    ['glass pane', { '1,64,0': post('glass_pane') }],
    ['iron bars', { '1,64,0': post('iron_bars') }],
    ['grave', { '1,64,0': ['end_rod', { facing: 'down' }] }, graves]
  ]) {
    const bot = stoneRoom({ ...SLAB_FRONT, ...cells })
    assert.strictEqual(seen(edit ? editBlocks(bot, edit) : bot), false, what)
  }
})

test('a wall two high across the line hides a furnace behind a slab, a lone wall post beside the line does not', () => {
  const wall = (sides, up) => ['cobblestone_wall', { east: 'none', west: 'none', north: sides, south: sides, up, waterlogged: false }]
  assert.strictEqual(seen(stoneRoom({ ...SLAB_FRONT, '1,64,0': wall('tall', false), '1,65,0': wall('tall', false) })), false, 'across')
  assert.strictEqual(seen(stoneRoom({ ...SLAB_FRONT, '1,64,0': wall('none', true) })), true, 'post')
})

test('a face behind a top slab shows by a lit cell above the slab on 1.7.10 only', () => {
  // A dark room, and a lit cell above the slab sealed off from it.
  const cells = { '-1,64,0': FURNACE, '0,64,0': TOP_SLAB, '0,65,0': ['air', {}, 15], '1,65,0': ['stone'], '0,66,0': ['stone'], '0,65,1': ['stone'], '0,65,-1': ['stone'] }
  assert.deepStrictEqual([true, false].map((legacy) => seen(stoneRoom(cells, [8, 64], 0), FURNACE_AT, legacy)), [true, false])
})

// A slab-floored pit at x 8 that puts the eye at y 64.12, under the top of a bottom slab at y 64.
const PIT = { '8,63,0': ['air', {}, 15], '8,62,0': SLAB }

test('a bottom slab behind another stays unseen from an eye below their tops, also with air between them', () => {
  const fronts = [{ '1,64,0': SLAB }, { '2,64,0': SLAB }]
  assert.deepStrictEqual(fronts.map((front) => seen(stoneRoom({ ...PIT, '0,64,0': SLAB, ...front }, [8, 62.5]), new Vec3(0, 64, 0))), [false, false])
})

test('a bottom slab shows from an eye below its top across open air, and behind another from an eye above their tops', () => {
  assert.strictEqual(seen(stoneRoom({ ...PIT, '0,64,0': SLAB }, [8, 62.5]), new Vec3(0, 64, 0)), true, 'open air')
  assert.strictEqual(seen(stoneRoom({ '0,64,0': SLAB, '1,64,0': SLAB }), new Vec3(0, 64, 0)), true, 'eye above')
})

test('a block counts as exposed by a neighbour exactly when the search counts its face toward sight', () => {
  const door = ['oak_door', { facing: 'east', half: 'lower', hinge: 'left', open: false, powered: false }]
  const trapdoor = ['oak_trapdoor', { facing: 'east', half: 'bottom', open: false, powered: false, waterlogged: false }]
  const post = (name) => [name, { east: false, west: false, north: false, south: false, waterlogged: false }]
  const neighbours = [
    ['stone', ['stone'], false],
    ['furnace', FURNACE, false],
    ['double slab', ['stone_slab', { type: 'double', waterlogged: false }], false],
    ['bottom slab', SLAB, true],
    ['top slab', TOP_SLAB, true],
    ['closed door', door, true],
    ['closed trapdoor', trapdoor, true],
    ['glass pane', post('glass_pane'), false],
    ['iron bars', post('iron_bars'), false],
    ['end rod', ['end_rod', { facing: 'down' }], true]
  ]
  for (const [what, neighbour, exposed] of neighbours) {
    const bot = stoneRoom({ '-1,64,0': ['stone'], '0,64,0': neighbour })
    const { isExposed, sightFace } = sight(bot, ['isExposed', 'sightFace'])
    const stateAt = (x, y, z) => bot.world.getColumn(x >> 4, z >> 4).getBlockStateId({ x: x & 15, y, z: z & 15 })
    assert.deepStrictEqual([isExposed(FURNACE_AT), sightFace(FURNACE_AT, stateAt)], [exposed, exposed], what)
  }
})

// A snow layer as stoneRoom places it, holding the room's light.
const snow = (layers, light = 15) => ['snow', { layers }, light]
const ORE_AT = new Vec3(5, 63, 0)

test('ore in the floor under a snow layer stays unseen and unnamed by find', () => {
  const views = []
  for (const layers of [1, 8]) {
    for (const x of [8, 2]) {
      const cells = { '5,63,0': ['coal_ore'], '5,64,0': snow(layers) }
      const { findVisible } = sight(stoneRoom(cells, [x, 64]), ['findVisible'], { Date: { now: () => 0 }, LEGACY_1710: true })
      const found = findVisible([ID('coal_ore')], 16, 1).map(({ pos }) => ck(pos.x, pos.y, pos.z))
      views.push(`${layers} layers, ${x} out: seen ${seen(stoneRoom(cells, [x, 64]), ORE_AT)}, found [${found}]`)
    }
  }
  assert.deepStrictEqual(views, ['1 layers, 8 out', '1 layers, 2 out', '8 layers, 8 out', '8 layers, 2 out'].map((v) => `${v}: seen false, found []`))
})

test('ore under a snow layer shows by a side face open to the lit room', () => {
  for (const layers of [1, 8]) {
    assert.strictEqual(seen(stoneRoom({ '5,63,0': ['coal_ore'], '5,64,0': snow(layers), '6,63,0': ['air', {}, 15] }), ORE_AT), true, `${layers} layers`)
  }
})

test('a furnace in a wall shows over a floor of snow from the eye of a body standing on it', () => {
  const cells = { '-1,64,0': FURNACE }
  for (let x = 0; x <= 10; x++) for (let z = -2; z <= 2; z++) cells[ck(x, 64, z)] = snow(2)
  assert.strictEqual(seen(stoneRoom(cells, [8, 64.125])), true)
})

test('a snow layer shows as a target', () => {
  for (const layers of [1, 8]) assert.strictEqual(seen(stoneRoom({ '5,64,0': snow(layers) }), new Vec3(5, 64, 0)), true, `${layers} layers`)
})

test('a line that is no sight line passes through a snow layer', () => {
  const { lineCell } = sight(stoneRoom({ '5,64,0': snow(8) }), ['lineCell'])
  assert.deepStrictEqual(lineCell(new Vec3(8.5, 64.5, 0.5), new Vec3(3.5, 64.5, 0.5), new Vec3(3, 64, 0)), new Vec3(4, 64, 0))
})

async function snowyRoom (t, light) {
  const cells = { '4,63,0': ['coal_ore'], '1,64,0': ['stone'] }
  for (let x = 2; x <= 7; x++) for (let z = -2; z <= 2; z++) cells[ck(x, 64, z)] = snow(1, light)
  const room = stoneRoom(cells, [8, 64], light)
  const { bot, plan } = await walkingBody(t, room.entity.position)
  Object.assign(bot, { world: room.world, blockAt: room.blockAt, time: room.time })
  const s = sight(bot, ['planKnown', 'knownMoves', 'seesLit', 'findVisible'], {
    ck,
    PLAN_KNOWN: new Map(),
    SEEN: new Set(),
    SIGHT_MEMO: { t: 0, cells: new Map() },
    SIGHT_MS: botConstant('SIGHT_MS'),
    GROUND_SPAN: botConstant('GROUND_SPAN'),
    SURFACE_DEPTH: botConstant('SURFACE_DEPTH'),
    panelAcross,
    Date: { now: () => 0 },
    LEGACY_1710: true
  })
  const moves = s.knownMoves(new Movements(bot))
  moves.canDig = false
  return { ...s, plan: (goal) => plan(goal, moves) }
}

test('a walk under a roof crosses a floor of snow the bot sees lit, and nothing names the floor', async (t) => {
  const room = await snowyRoom(t, 15)
  assert.deepStrictEqual([room.planKnown(new Vec3(4, 63, 0)), room.plan(new goals.GoalBlock(1, 65, 0)).status], ['solid', 'success'])
  assert.strictEqual(room.seesLit(new Vec3(4, 63, 0), 64), false, 'the ore under the snow')
  assert.deepStrictEqual(Array.from(room.findVisible([ID('coal_ore')], 16, 1), ({ pos }) => [pos.x, pos.y, pos.z]), [])
})

test('the floor under a snow layer in the dark past the reach of unlit sight stays unknown to the walk', async (t) => {
  assert.strictEqual((await snowyRoom(t, 0)).planKnown(new Vec3(2, 63, 0)), null)
})
