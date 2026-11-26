'use strict'
// A block reaches the pilot only in line of sight from the head and within the distance its light carries.
const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const vm = require('node:vm')
const { Vec3 } = require('vec3')
const { goals, Movements } = require('mineflayer-pathfinder')
const { ambientChange, sameVein } = require('../lib/wake')
const { sectionColumns, floorPhrase } = require('../lib/section')
const { GRAVESTONE } = require('../lib/server-overrides')
const { flatText } = require('../lib/flat-text')
const { STANCES } = require('../lib/bot/stances')
const { expireConfirmed } = require('../lib/shelter')
const { balanced, botConstant, wiredSource, groundMemory, blockWorld, sectionWorld, loadBotFunctions, routeHandler, runRoute, reflexIn, combatReflexIn, claimRescue } = require('./helpers')

const ck = (x, y, z) => x + ',' + y + ',' + z
const IDS = { air: 0, coal_ore: 1, iron_ore: 2, stone: 3, diamond_ore: 4, wheat: 11, chest: 12, oak_log: 13 }
const NOON = 6000
const MIDNIGHT = 18000

// Stone opened where open(x, y, z), ores keyed 'x,y,z', light by (x, z), the body at x = at, z = 0.
// blockAt takes a Vec3 and floors it, as prismarine-world does.
function world ({ open, ores = {}, light, skyLight = () => 0, at = 0, timeOfDay = NOON }) {
  const blockAt = (pos) => {
    const p = pos.floored()
    const name = ores[ck(p.x, p.y, p.z)] || (open(p.x, p.y, p.z) ? 'air' : 'stone')
    const air = name === 'air'
    return { name, type: IDS[name], boundingBox: air ? 'empty' : 'block', shapes: air ? [] : [[0, 0, 0, 1, 1, 1]], position: new Vec3(p.x, p.y, p.z), light: air ? light(p.x, p.z) : 0, skyLight: air ? skyLight(p.x, p.z) : 0, getProperties: () => ({}) }
  }
  const position = new Vec3(at + 0.5, 64, 0.5)
  const findBlocks = ({ matching, maxDistance, count }) => Object.keys(ores)
    .map((k) => new Vec3(...k.split(',').map(Number)))
    .filter((p) => matching.includes(IDS[ores[ck(p.x, p.y, p.z)]]) && p.distanceTo(position) <= maxDistance)
    .sort((a, b) => a.distanceTo(position) - b.distanceTo(position))
    .slice(0, count)
  const blocks = [{ id: 1, name: 'coal_ore' }, { id: 2, name: 'iron_ore' }, { id: 4, name: 'diamond_ore' }, { id: 11, name: 'wheat', states: [{ name: 'age', num_values: 8 }] }]
  return sectionWorld(blockWorld({
    shared: { ready: true, mcData: { blocksArray: blocks, blocksByName: Object.fromEntries(blocks.map((b) => [b.name, b])), blocks: Object.fromEntries(blocks.map((b) => [b.id, b])) } },
    bot: { entity: { position, yaw: 0 }, blockAt, findBlocks, time: { timeOfDay, age: 100000, doDaylightCycle: true }, game: { minY: -64, height: 384 }, inventory: { slots: [] }, registry: REGISTRY },
    ck,
    recentOwnEdits: new Map(),
    Vec3,
    SEEN: new Set(),
    ESTIMATED_LIGHT: new Map(),
    SKY_IN_SIGHT: new Map(),
    SKY_SEEN: { at: null, timeOfDay: null, age: null, cycle: null },
    SIGHT_MEMO: { t: 0, cells: new Map() },
    SIGHT_MS: botConstant('SIGHT_MS'),
    LEGACY_1710: false,
    GRAVESTONE,
    ...groundMemory()
  }), Object.keys(ores))
}

// An empty station memory as bot.js keeps it.
const stationMemory = () => ({ STATIONS: new Map(), STATION_CAP: botConstant('STATION_CAP'), STATION_RE: botConstant('STATION_RE'), stationEdits: 0 })

// A room at x 0..5 with coal in its west wall, joined by a z 1 passage to a lit cave at x 7..10 behind a wall at x 6, with iron in the cave ceiling.
function cave (roomLight, at = 0) {
  const open = (x, y, z) => (y === 64 || y === 65) &&
    ((z === 0 && x >= 0 && x <= 5) || (z === 1 && x >= 5 && x <= 10) || (z === 0 && x >= 7 && x <= 10))
  const ores = { '-1,65,0': 'coal_ore', '9,66,0': 'iron_ore' }
  return world({ open, ores, light: (x, z) => (z === 0 && x <= 5 ? roomLight : 15), at })
}

const LIT = 15
const DARK = 0
// The room's far end, 5.5 blocks from the coal.
const FAR_END = 5
const hidden = (reply) => assert.doesNotMatch(JSON.stringify(reply), /iron|9,66|"x":9,"y":66/)

test('find names ore in lit sight, never ore around a corner or in the dark', () => {
  const find = (env, name) => runRoute('/find', { name }, env)
  assert.deepStrictEqual(find(cave(LIT), 'coal').blocks.map((b) => [b.name, b.pos.x, b.pos.y, b.pos.z]), [['coal_ore', -1, 65, 0]], 'control: in sight')
  const iron = find(cave(LIT), 'iron')
  assert.strictEqual(iron.count, 0)
  hidden(iron)
  assert.strictEqual(find(cave(DARK, FAR_END), 'coal').count, 0, 'in sight, in total darkness')
})

test('find gives each crop in sight its age and whether it is fully grown', () => {
  const env = world({ open: (x, y) => y >= 64, ores: { '2,64,0': 'wheat', '4,64,0': 'wheat' }, light: () => LIT, skyLight: () => 15 })
  const ages = { '2,64,0': 7, '4,64,0': 3 }
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => ({ ...base(p), getProperties: () => ({ age: String(ages[ck(p.x, p.y, p.z)]) }) })
  const found = runRoute('/find', { name: 'wheat' }, env).blocks.map((b) => [b.pos.x, b.age, b.mature])
  assert.deepStrictEqual(found, [[2, 7, true], [4, 3, false]])
})

const LAVA = { name: 'lava', type: 8, boundingBox: 'empty', light: 15, metadata: 0, getProperties: () => ({ level: '0' }) }
const current = (light) => ({ name: 'water', type: 9, boundingBox: 'empty', light, metadata: 3 })
const still = (light) => ({ name: 'water', type: 9, boundingBox: 'empty', light, metadata: 0 })
const AIR = { name: 'air', boundingBox: 'empty', light: LIT }
// An air pocket at 1,64,-2 behind the room's north wall, beside the cell at 2,64,-2.
const behindWall = (block) => ({ '1,64,-2': AIR, '2,64,-2': block })

const tunnel = (len, light) => world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x < len, ores: { [`${len},65,0`]: 'coal_ore' }, light: () => light })
const findsCoal = (env) => runRoute('/find', { name: 'coal' }, env).count === 1

test('a thing shows 4, 4, 6, 8, 16 and 24 blocks out at light 0 to 5, and at any distance from light 6', () => {
  const { levelRange } = loadBotFunctions(['levelRange'], {})
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 15].map(levelRange), [4, 4, 6, 8, 16, 24, Infinity, Infinity, Infinity])
})

test('ore shows only as far as the light on it carries', () => {
  for (const [light, shows] of [[0, 4], [1, 4], [2, 6], [3, 8], [4, 16], [5, 24]]) {
    assert.strictEqual(findsCoal(tunnel(shows, light)), true, `light ${light}, ${shows} blocks out`)
    assert.strictEqual(findsCoal(tunnel(shows + 1, light)), false, `light ${light}, ${shows + 1} blocks out`)
  }
  assert.strictEqual(findsCoal(tunnel(40, 6)), true, 'light 6, 40 blocks out')
  assert.strictEqual(findsCoal(tunnel(40, 7)), true, 'light 7, 40 blocks out')
})

test('open sky at midnight shows ore as light 6 does, sky light 12 as light 3', () => {
  const plain = (out, timeOfDay, sky = 15) => world({ open: (x, y) => y >= 64, ores: { [`${out},64,0`]: 'coal_ore' }, light: () => 0, skyLight: () => sky, timeOfDay })
  assert.strictEqual(findsCoal(plain(40, NOON)), true, 'control: noon')
  assert.strictEqual(findsCoal(plain(40, MIDNIGHT)), true, 'open sky')
  assert.strictEqual(findsCoal(plain(8, MIDNIGHT, 12)), true, 'sky light 12, 8 blocks out')
  assert.strictEqual(findsCoal(plain(9, MIDNIGHT, 12)), false, 'sky light 12, 9 blocks out')
  assert.strictEqual(findsCoal(plain(4, NOON, 0)), true, 'sky light 0 at noon, 4 blocks out')
  assert.strictEqual(findsCoal(plain(5, NOON, 0)), false, 'sky light 0 at noon, 5 blocks out')
})

test('the night sky dims open ground only by its darkening past 2', () => {
  for (const [timeOfDay, darken, range] of [[NOON, 0, 24], [12100, 1, 24], [12300, 2, 24], [12450, 3, 16], [MIDNIGHT, 11, 4], [23500, 3, 16], [23700, 2, 24], [23900, 1, 24]]) {
    const env = world({ open: (x, y) => y >= 64, light: () => 0, skyLight: () => 5, timeOfDay })
    const { skyDarken, lightRange } = loadBotFunctions(['skyDarken', 'lightRange'], env)
    assert.strictEqual(skyDarken(), darken, `control: the darkening at ${timeOfDay}`)
    assert.strictEqual(lightRange(new Vec3(3, 64, 0)), range, `at ${timeOfDay}`)
  }
})

test('a floor block five out shows by its top face, never under a block laid over it', () => {
  // A lit corridor with coal in its floor at x 5, its east face open to a hole at 6,63,0.
  const floor = (covered) => world({
    open: (x, y, z) => z === 0 && ((x === 6 && y === 63) || ((y === 64 || y === 65) && x >= 0 && x <= 9 && !(covered && x === 5 && y === 64))),
    ores: { '5,63,0': 'coal_ore' },
    light: () => LIT
  })
  assert.strictEqual(findsCoal(floor(false)), true)
  const covered = runRoute('/find', { name: 'coal' }, floor(true))
  assert.strictEqual(covered.count, 0)
  assert.doesNotMatch(JSON.stringify(covered), /coal_ore|"x":5,"y":63/)
})

test('ore open only on its bottom face to a dug cell shows from below at an angle', () => {
  // A lit tunnel east along z 0, the wall cell 4,65,1 dug out and diamond above it.
  const env = world({
    open: (x, y, z) => (z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 6) || (x === 4 && y === 65 && z === 1),
    ores: { '4,66,1': 'diamond_ore' },
    light: () => LIT
  })
  assert.deepStrictEqual(runRoute('/find', { name: 'diamond' }, env).blocks.map((b) => [b.pos.x, b.pos.y, b.pos.z]), [[4, 66, 1]])
})

test('ore facing the bot from behind a wall stays hidden in every reply', async () => {
  // A lit tunnel along z 0, a wall at z 1, a lit pocket along z 2 with diamond in its far wall at 5,64,3.
  const behind = () => withHands(world({
    open: (x, y, z) => (z === 0 || z === 2) && (y === 64 || y === 65) && x >= 0 && x <= 9,
    ores: { '5,64,3': 'diamond_ore' },
    light: () => LIT
  }))
  const leak = /diamond|"x":5,"y":64,"z":3|5,64,3/
  const found = runRoute('/find', { name: 'diamond' }, behind())
  assert.strictEqual(found.count, 0)
  assert.doesNotMatch(JSON.stringify(found), leak)
  const at = { x: '5', y: '64', z: '3' }
  for (const route of ['/blockat', '/use']) {
    const { handle, res } = routeHandler(route, behind())
    await handle({ query: at }, res)
    assert.match(res.error.message, UNSEEN, route)
    assert.strictEqual(res.body, undefined, route)
    assert.doesNotMatch(res.error.message, leak, route)
  }
})

// Light data by block type: 5 torch, 6 end_rod, 7 fire, 8 lava, 9 water, 11 wheat, 12 chest, 13 oak_log.
const REGISTRY = { blocks: { 0: { emitLight: 0, filterLight: 0 }, 1: { emitLight: 0, filterLight: 15 }, 2: { emitLight: 0, filterLight: 15 }, 3: { emitLight: 0, filterLight: 15 }, 4: { emitLight: 0, filterLight: 15 }, 5: { emitLight: 14, filterLight: 0 }, 6: { emitLight: 14, filterLight: 0 }, 7: { emitLight: 15, filterLight: 0 }, 8: { emitLight: 15, filterLight: 1 }, 9: { emitLight: 0, filterLight: 1 }, 11: { emitLight: 0, filterLight: 0 }, 12: { emitLight: 0, filterLight: 0 }, 13: { emitLight: 0, filterLight: 15 } } }
const block = (name, type, boundingBox) => (p) => ({ name, type, stateId: type, boundingBox, position: new Vec3(...p), getProperties: () => ({}) })
const stoneAt = block('stone', 3, 'block')
const airAt = block('air', 0, 'empty')
const torchAt = block('torch', 5, 'empty')

// Makes env.bot an emitter and wires it to the block update and chunk load handlers of bot.js.
function wireLight (env) {
  env.bot = Object.assign(new EventEmitter(), env.bot, { registry: REGISTRY })
  env.GRAVESTONE = GRAVESTONE
  const lines = [...wiredSource().matchAll(/^bot\.on\('(?:blockUpdate|chunkColumnLoad)', (?:\(\w+\) => )?([A-Za-z_$][\w$]*)\b.*\)$/gm)]
  vm.runInContext(lines.map((m) => m[0]).join('\n'), loadBotFunctions(lines.map((m) => m[1]), env))
  return env
}

test('a gravestone placed on a 1.7.10 server lights nothing, an end_rod on 1.21.11 does', () => {
  // The server overrides show the 1.7.10 gravestone under the end_rod block type.
  const lightBeside = (name) => {
    const env = wireLight(tunnel(11, DARK))
    env.bot.emit('blockUpdate', airAt([9, 64, 0]), block(name, 6, 'empty')([9, 64, 0]))
    const at = new Vec3(8, 64, 0)
    return env.heldLight(at, env.bot.blockAt(at)).light
  }
  assert.strictEqual(lightBeside('end_rod'), 13)
  assert.strictEqual(lightBeside(GRAVESTONE), 0)
})

test('a placed torch lights the cells within its falloff, not past it or through rock', () => {
  // The coal at 30,65,0 shows from 29.5 blocks out by light 6 on the cell before it.
  const coalAfter = (torch) => {
    const env = wireLight(tunnel(30, DARK))
    env.bot.emit('blockUpdate', stoneAt(torch), torchAt(torch))
    return findsCoal(env)
  }
  assert.strictEqual(coalAfter([22, 64, 0]), true, '8 steps from the cell before the coal')
  assert.strictEqual(coalAfter([21, 64, 0]), false, '9 steps')
  assert.strictEqual(coalAfter([29, 65, 2]), false, '2 cells away behind rock')
})

test('a torch taken away darkens the cells it could have lit, not those lit past its reach, until fresh light arrives', () => {
  const torchTaken = (light) => {
    const env = wireLight(world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x < 20, ores: { '20,65,0': 'coal_ore' }, light }))
    env.bot.emit('blockUpdate', torchAt([17, 65, 0]), airAt([17, 65, 0]))
    return env
  }
  const torchLit = torchTaken((x) => Math.max(0, 14 - Math.abs(x - 17)))
  assert.strictEqual(findsCoal(torchLit), false, 'lit by the torch alone')
  assert.strictEqual(findsCoal(torchTaken((x) => (x === 19 ? 13 : 0))), true, 'brighter than the torch reaches')
  torchLit.bot.emit('chunkColumnLoad', new Vec3(16, 0, 0))
  assert.strictEqual(findsCoal(torchLit), true, 'the light of a fresh chunk')
})

test('a cell opened beside a lit one takes its light, one level down', () => {
  const env = wireLight(tunnel(3, 5))
  const at = new Vec3(1, 65, -1)
  env.bot.emit('blockUpdate', stoneAt([1, 65, -1]), airAt([1, 65, -1]))
  assert.deepStrictEqual({ ...env.heldLight(at, env.bot.blockAt(at)) }, { light: 4, skyLight: 0 })
})

function litRow (legacy, light, walls = new Set()) {
  return wireLight({ ...world({ open: (x, y, z) => z === 0 && y === 64 && x >= 0 && x < 20 && !walls.has(x), light }), LEGACY_1710: legacy })
}
const falloff = (...torches) => (x) => Math.max(0, ...torches.map((t) => 14 - Math.abs(x - t)))
const rowLight = (env) => Array.from({ length: 20 }, (_, x) => env.heldLight(new Vec3(x, 64, 0), env.bot.blockAt(new Vec3(x, 64, 0))).light)
const row = (f) => Array.from({ length: 20 }, (_, x) => f(x))

test('a torch taken from beside another on a 1.7.10 server leaves the light the other gives, on 1.21.11 it darkens the cells it could have lit', () => {
  const taken = (legacy) => {
    const env = litRow(legacy, falloff(5, 15))
    env.bot.emit('blockUpdate', { ...torchAt([15, 64, 0]), light: 14 }, airAt([15, 64, 0]))
    return rowLight(env)
  }
  assert.deepStrictEqual(taken(true), row(falloff(5)))
  assert.deepStrictEqual(taken(false), row((x) => (x < 10 ? falloff(5)(x) : 0)))
})

test('a stone laid in a lit tunnel on a 1.7.10 server takes away the light that reached past it only through its cell, on 1.21.11 the block light stays', () => {
  const laid = (legacy) => {
    const walls = new Set()
    const env = litRow(legacy, falloff(2, 19), walls)
    walls.add(8)
    env.bot.emit('blockUpdate', { ...airAt([8, 64, 0]), light: 8 }, stoneAt([8, 64, 0]))
    return rowLight(env)
  }
  assert.deepStrictEqual(laid(true), row((x) => (x < 8 ? falloff(2, 19)(x) : x === 8 ? 0 : falloff(19)(x))))
  assert.deepStrictEqual(laid(false), row((x) => (x === 8 ? 0 : falloff(2, 19)(x))))
})

test('a wall dug between a lit room and a dark tunnel on a 1.7.10 server lets the light on down the tunnel, on 1.21.11 only the opened cell takes it', () => {
  const dug = (legacy) => {
    const walls = new Set([10])
    const env = litRow(legacy, (x) => (x < 10 ? 12 : 0), walls)
    walls.delete(10)
    env.bot.emit('blockUpdate', stoneAt([10, 64, 0]), airAt([10, 64, 0]))
    return rowLight(env)
  }
  assert.deepStrictEqual(dug(true), row((x) => (x < 10 ? 12 : 21 - x)))
  assert.deepStrictEqual(dug(false), row((x) => (x < 10 ? 12 : x === 10 ? 11 : 0)))
})

test('a cell opened under open sky takes the full sky light, one under a roof a level less', () => {
  const skyAfterDig = (roof) => {
    const env = wireLight(world({ open: (x, y, z) => y >= 64 && !(roof && x === 0 && z === 0 && y === 70), light: () => 0, skyLight: () => 15 }))
    const at = new Vec3(0, 63, 0)
    env.bot.emit('blockUpdate', stoneAt([0, 63, 0]), airAt([0, 63, 0]))
    return env.heldLight(at, env.bot.blockAt(at)).skyLight
  }
  assert.strictEqual(skyAfterDig(false), 15)
  assert.strictEqual(skyAfterDig(true), 14, 'rock at y 70')
})

test('a cell opened under open sky in a 1.7.10 dimension takes the full sky light', () => {
  const env = wireLight(world({ open: (x, y) => y >= 64, light: () => 0, skyLight: () => 15 }))
  const modern = env.bot.blockAt
  env.bot.game = { minY: 0, height: 256 }
  env.bot.blockAt = (p) => (p.y < 0 || p.y > 255 ? null : modern(p))
  const at = new Vec3(0, 63, 0)
  env.bot.emit('blockUpdate', stoneAt([0, 63, 0]), airAt([0, 63, 0]))
  assert.strictEqual(env.heldLight(at, env.bot.blockAt(at)).skyLight, 15)
})

// A room at x 10..12, z -1..1 on the floor at y 63, walled to y 66 under open sky, the body at x = at. Its air holds
// sky light 15 in the chunk, and its roof at y 66 is laid and taken off again roofs times after the chunk arrived.
function roomUnder (at, roofs) {
  const roof = new Set()
  const wall = (x, z) => x >= 9 && x <= 13 && z >= -2 && z <= 2 && (x === 9 || x === 13 || z === -2 || z === 2)
  const env = wireLight(world({ open: (x, y, z) => y >= 64 && !(y <= 66 && wall(x, z)) && !roof.has(ck(x, y, z)), light: () => 0, skyLight: () => 15, at }))
  for (let i = 0; i < roofs; i++) {
    for (let x = 10; x <= 12; x++) for (let z = -1; z <= 1; z++) {
      const k = ck(x, 66, z)
      const laid = !roof.has(k)
      if (laid) roof.add(k)
      else roof.delete(k)
      env.bot.emit('blockUpdate', (laid ? airAt : stoneAt)([x, 66, z]), (laid ? stoneAt : airAt)([x, 66, z]))
    }
  }
  return env
}

test('a roof laid over a room takes away the open sky its held light still shows', () => {
  const floorKnown = (roofs) => loadBotFunctions(['knownCell'], roomUnder(0, roofs)).knownCell(new Vec3(11, 63, 0))
  assert.strictEqual(floorKnown(0), true, 'control: open to the sky')
  assert.strictEqual(floorKnown(1), false, 'the floor, unseen from outside the walls')
  assert.strictEqual(floorKnown(2), true, 'the roof taken off again')
  const skyInside = (roofs) => loadBotFunctions(['skyInSight'], roomUnder(11, roofs)).skyInSight()
  assert.strictEqual(skyInside(0), true, 'control: open to the sky')
  assert.strictEqual(skyInside(1), false)
})

test('a roof laid high over open ground on a 1.21.11 server leaves the cells below it the sky light of a covered cell', () => {
  // A 1.21.11 server sends sky light for this column only up to y 79.
  const roof = new Set()
  const env = wireLight(world({ open: (x, y, z) => y >= 64 && !roof.has(ck(x, y, z)), light: () => 0 }))
  env.bot.game.dimension = 'overworld'
  const sent = env.bot.blockAt
  env.bot.blockAt = (p) => {
    const b = sent(p)
    return { ...b, skyLight: b.name === 'air' && p.y < 80 ? 15 : 0 }
  }
  roof.add(ck(0, 100, 0))
  env.bot.emit('blockUpdate', airAt([0, 100, 0]), stoneAt([0, 100, 0]))
  const sky = (y) => env.heldLight(new Vec3(0, y, 0), env.bot.blockAt(new Vec3(0, y, 0))).skyLight
  assert.deepStrictEqual([sky(99), sky(70)], [14, 14])
})

test('water high over open ground on a 1.21.11 server holds the sky light that reaches it through the water above', () => {
  // A stone basin at y 97 to 100 holds water three deep, above y 79, the highest a 1.21.11 server sent sky light for.
  const basin = (x, y, z) => Math.abs(x) <= 1 && Math.abs(z) <= 1 && y >= 97 && y <= 100
  const pool = (x, y, z) => x === 0 && z === 0 && y >= 98 && y <= 100
  const env = wireLight(world({ open: (x, y, z) => y >= 64 && !basin(x, y, z), light: () => 0 }))
  env.bot.game.dimension = 'overworld'
  const sent = env.bot.blockAt
  env.bot.blockAt = (pos) => {
    const p = pos.floored()
    const b = pool(p.x, p.y, p.z) ? block('water', 9, 'empty')([p.x, p.y, p.z]) : sent(p)
    return { ...b, light: 0, skyLight: b.name === 'air' && p.y < 80 ? 15 : 0 }
  }
  const sky = (y) => env.heldLight(new Vec3(0, y, 0), env.bot.blockAt(new Vec3(0, y, 0))).skyLight
  assert.deepStrictEqual([sky(101), sky(100), sky(99), sky(98)], [15, 14, 13, 12])
})

// A 1.7.10 world from y 0 to 255 with a pool three deep at 0,61..63,0 in the ground at y 63 over an air pocket at
// 0,60,0, open to the sky until a roof is laid at 0,64,0. The chunk holds the sky light a 1.7.10 server sends there.
function pool1710 (roofed) {
  const roof = new Set()
  const env = wireLight({ ...world({ open: (x, y, z) => (y >= 64 && !roof.has(ck(x, y, z))) || (x === 0 && y === 60 && z === 0), light: () => 0 }), LEGACY_1710: true, LEGACY_WATER_FILTER: botConstant('LEGACY_WATER_FILTER') })
  env.bot.game = { minY: 0, height: 256, dimension: 'overworld' }
  const ground = env.bot.blockAt
  const sent = { 63: 12, 62: 9, 61: 6, 60: 5 }
  env.bot.blockAt = (pos) => {
    const p = pos.floored()
    if (p.y < 0 || p.y > 255) return null
    const column = p.x === 0 && p.z === 0
    const b = column && p.y >= 61 && p.y <= 63 ? block('water', 9, 'empty')([p.x, p.y, p.z]) : ground(p)
    return { ...b, light: 0, skyLight: column && p.y in sent ? sent[p.y] : b.name === 'air' ? 15 : 0 }
  }
  if (roofed) {
    roof.add(ck(0, 64, 0))
    env.bot.emit('blockUpdate', airAt([0, 64, 0]), stoneAt([0, 64, 0]))
  }
  return (y) => env.heldLight(new Vec3(0, y, 0), env.bot.blockAt(new Vec3(0, y, 0))).skyLight
}

test('water on a 1.7.10 server dims sky light by 3 a cell, and a cell below it by at least 1', () => {
  assert.deepStrictEqual([64, 63, 62, 61, 60].map(pool1710(false)), [15, 12, 9, 6, 5])
  assert.deepStrictEqual([63, 62, 61].map(pool1710(true)), [11, 8, 5], 'under a roof')
})

test('air under one cell of water on a 1.21.11 server takes sky light at least 1 below the water', () => {
  // A stone pocket at y 98 to 100 above y 79, the highest a 1.21.11 server sent sky light for, water at 0,100,0 over air at 0,99,0.
  const pocket = (x, y, z) => Math.abs(x) <= 1 && Math.abs(z) <= 1 && y >= 98 && y <= 100 && !(x === 0 && z === 0 && y === 99)
  const env = wireLight(world({ open: (x, y, z) => y >= 64 && !pocket(x, y, z), light: () => 0 }))
  env.bot.game.dimension = 'overworld'
  const sent = env.bot.blockAt
  env.bot.blockAt = (pos) => {
    const p = pos.floored()
    const b = p.x === 0 && p.y === 100 && p.z === 0 ? block('water', 9, 'empty')([p.x, p.y, p.z]) : sent(p)
    return { ...b, light: 0, skyLight: b.name === 'air' && p.y < 80 ? 15 : 0 }
  }
  const sky = (y) => env.heldLight(new Vec3(0, y, 0), env.bot.blockAt(new Vec3(0, y, 0))).skyLight
  assert.deepStrictEqual([sky(101), sky(100), sky(99)], [15, 14, 13])
})

test('a fence, gate or wall on open ground lets the sky through to the floor beneath it', () => {
  // 1.21 data marks fences, gates and walls opaque, though light crosses them undimmed.
  const beneath = (name) => {
    const env = world({ open: (x, y) => y >= 64, light: () => 0 })
    env.bot.game.dimension = 'overworld'
    env.bot.registry = { blocks: { ...REGISTRY.blocks, 10: { emitLight: 0, filterLight: name === 'stone' ? 15 : 0 } } }
    const sent = env.bot.blockAt
    env.bot.blockAt = (pos) => (pos.floored().equals(new Vec3(0, 64, 0)) ? { ...block(name, 10, 'block')([0, 64, 0]), light: 0, skyLight: 0 } : sent(pos))
    const { heldLight, onSurface } = loadBotFunctions(['heldLight', 'onSurface'], env)
    const post = new Vec3(0, 64, 0)
    const floor = new Vec3(0, 63, 0)
    return [heldLight(post, env.bot.blockAt(post)).skyLight, onSurface(floor, env.bot.blockAt(floor))]
  }
  assert.deepStrictEqual(beneath('stone'), [0, false], 'control: a block light does not cross')
  for (const name of ['oak_fence', 'oak_fence_gate', 'cobblestone_wall']) assert.deepStrictEqual(beneath(name), [15, true], name)
})

test('the ground top read from a column\'s state ids is the one a block by block scan finds, and none in an unloaded column', () => {
  const registry = require('prismarine-registry')('1.21.11')
  const Block = require('prismarine-block')(registry)
  const Chunk = require('prismarine-chunk')(registry)
  const World = require('prismarine-world')(registry)
  const world = new World(null, null, 0).sync
  world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }))
  const lay = (x, y, name) => world.setBlockStateId(new Vec3(x, y, 0), Block.fromProperties(name, {}, 0).stateId)
  const NAMES = ['air', 'glass', 'oak_leaves', 'oak_fence', 'water', 'stone']
  for (const [y, name] of [[90, 'glass'], [85, 'oak_fence'], [80, 'oak_leaves'], [75, 'water'], [70, 'stone']]) lay(0, y, name)
  NAMES.forEach((name, i) => { lay(i + 1, 70, name); lay(i + 1, 60, 'stone') })
  const env = {
    bot: { world, registry, game: { minY: -64, height: 384 }, blockAt () { throw new Error('groundTop read a block object') } },
    ...groundMemory(),
    loadBlock: require('prismarine-block')
  }
  const { groundTop, lightClear } = loadBotFunctions(['groundTop', 'lightClear'], env)
  const blockScan = (x) => {
    for (let y = 319; y >= -64; y--) if (!lightClear(world.getBlock(new Vec3(x, y, 0)))) return y
    return -65
  }
  const columns = [0, ...NAMES.map((name, i) => i + 1)]
  assert.deepStrictEqual(columns.map(blockScan), [80, 60, 60, 70, 60, 70, 70], 'control: glass and fences let light through')
  assert.deepStrictEqual(columns.map((x) => groundTop(x, 0)), columns.map(blockScan))
  assert.strictEqual(groundTop(100, 100), null)
})

// Open sky over ground at y 63, cut by a ravine at x 3..12 with its floor block at y floor, the body at x = at.
function ravine (floor, at = 0) {
  const env = world({ open: (x, y) => y > (x >= 3 && x <= 12 ? floor : 63), light: () => LIT, skyLight: () => 15, at })
  env.bot.registry = REGISTRY
  return env
}

test('a ravine floor 20 down shows in lit sight or from memory', () => {
  const known = (env) => loadBotFunctions(['knownCell'], env).knownCell(new Vec3(10, 44, 0))
  assert.strictEqual(known(ravine(43)), false, 'control: from the ground away from the edge')
  assert.strictEqual(known(ravine(43, 2)), true, 'at the edge, looking down')
  const seen = ravine(43)
  seen.SEEN.add(ck(10, 44, 0))
  assert.strictEqual(known(seen), true, 'seen earlier')
})

// Ground at y 63 under open sky, at y 83 where high(x, z) and deep below 63 where low(x, z), unloaded where unloaded(x).
function relief ({ high = () => false, low = () => false, deep = 20, unloaded = () => false }) {
  const top = (x, z) => (high(x, z) ? 83 : low(x, z) ? 63 - deep : 63)
  const env = world({ open: (x, y, z) => y > top(x, z), light: () => LIT, skyLight: () => 15 })
  const loaded = env.bot.blockAt
  env.bot.blockAt = (p) => (unloaded(p.x) ? null : loaded(p))
  env.bot.registry = REGISTRY
  return env
}
// knownCell of cells at z 100, out of sight of the body at 0,64,0.
const knownFar = (env, cells) => {
  const { knownCell, cellKnown } = loadBotFunctions(['knownCell', 'cellKnown'], env)
  return cells.map(([x, y]) => {
    assert.strictEqual(cellKnown(new Vec3(x, y, 100)), false, `control: ${x},${y},100 out of sight`)
    return knownCell(new Vec3(x, y, 100))
  })
}

test('out of sight the surface is known beside a cliff 20 high and on a ravine floor 10 down, never in a trench 20 deep', () => {
  assert.deepStrictEqual({
    cliffFoot: knownFar(relief({ high: (x) => x <= -5 }), [[-4, 64], [-4, 63]]),
    shallowRavine: knownFar(relief({ low: (x) => x >= 3 && x <= 12, deep: 10 }), [[10, 54], [10, 53]]),
    ravineAlongZ: knownFar(relief({ low: (x) => x >= 0 && x <= 2 }), [[1, 44], [1, 43], [0, 44]]),
    ravineAlongX: knownFar(relief({ low: (x, z) => z >= 99 && z <= 101 }), [[1, 44], [1, 43]]),
    widestRavine: knownFar(relief({ low: (x) => x >= 0 && x <= 14 }), [[7, 44], [7, 43]]),
    valley: knownFar(relief({ high: (x) => x <= -10 || x >= 10 }), [[0, 64], [0, 63]])
  }, {
    cliffFoot: [true, true],
    shallowRavine: [true, true],
    ravineAlongZ: [false, false, false],
    ravineAlongX: [false, false],
    widestRavine: [false, false],
    valley: [true, true]
  })
})

test('an unloaded column hides the surface only where it could hold the far wall of a trench', () => {
  const unloaded = (x) => x <= -3
  assert.deepStrictEqual(knownFar(relief({ unloaded }), [[0, 64]]), [true], 'open ground')
  assert.deepStrictEqual(knownFar(relief({ unloaded, low: (x) => x >= -2 && x <= 2 }), [[1, 44]]), [false], 'a ravine floor below its east wall')
})

test('a field stays on the surface in a world from y 0 to 255 that holds no block outside it', () => {
  const env = relief({})
  const loaded = env.bot.blockAt
  env.bot.blockAt = (p) => (p.y < 0 || p.y > 255 ? null : loaded(p))
  env.bot.game = { minY: 0, height: 256 }
  assert.deepStrictEqual(knownFar(env, [[0, 64], [0, 63]]), [true, true])
})

const fireAt = block('fire', 7, 'empty')
const lavaAt = (level) => (p) => ({ ...block('lava', 8, 'empty')(p), stateId: 80 + level, getProperties: () => ({ level: String(level) }) })

test('fire and flowing lava relight nothing, a placed torch or lava source lights its falloff', () => {
  // A dark field, the cell at 0,64,0 changing from what was to what is.
  const after = (was, is) => {
    const env = wireLight(world({ open: (x, y) => y >= 64, light: () => 0 }))
    const base = env.bot.blockAt
    let reads = 0
    env.bot.blockAt = (p) => { reads++; return base(p) }
    env.bot.emit('blockUpdate', was([0, 64, 0]), is([0, 64, 0]))
    const at = new Vec3(3, 64, 0)
    return { light: env.heldLight(at, base(at)).light, reads }
  }
  for (const [was, is, what] of [[airAt, fireAt, 'fire flaring up'], [fireAt, airAt, 'fire going out'], [lavaAt(2), lavaAt(3), 'lava flowing']]) {
    const { light, reads } = after(was, is)
    assert.strictEqual(light, 0, what)
    assert.ok(reads < 20, `${what} read ${reads} cells`)
  }
  assert.strictEqual(after(airAt, torchAt).light, 11, 'control: a torch')
  assert.strictEqual(after(airAt, lavaAt(0)).light, 12, 'a lava source poured from a bucket')
})

test('ore under lava or more than three cells of water is not named', () => {
  const room = (over) => {
    const env = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 3, ores: { '1,63,0': 'diamond_ore' }, light: () => LIT })
    return over ? withCells(env, { '1,64,0': over }) : env
  }
  const diamonds = (env) => runRoute('/find', { name: 'diamond' }, env)
  assert.strictEqual(diamonds(room(null)).count, 1, 'control: under air')
  const lava = diamonds(room(LAVA))
  assert.strictEqual(lava.count, 0)
  assert.doesNotMatch(JSON.stringify(lava), /diamond_ore/)
  // A tunnel to the coal with len cells of water from x 1.
  const flooded = (len) => withCells(tunnel(len + 1, LIT), Object.fromEntries([64, 65].flatMap((y) => Array.from({ length: len }, (_, i) => [`${i + 1},${y},0`, still(LIT)]))))
  assert.strictEqual(findsCoal(flooded(3)), true, 'control: three cells of water')
  assert.strictEqual(findsCoal(flooded(4)), false)
})

// A tunnel along z 0 to x 12, walled at x 5 with wall, with lava at chunk light 0 at each key of lava, at its level.
function lavaTunnel (lava, { wall = false, light = DARK } = {}) {
  const cells = Object.fromEntries(Object.entries(lava).map(([k, level]) => [k, { ...LAVA, light: DARK, getProperties: () => ({ level: String(level) }) }]))
  const env = sectionWorld(withCells(world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 12 && !(wall && x === 5), light: () => light }), cells), Object.keys(lava))
  env.shared.mcData.blocksByName.lava = { id: LAVA.type, name: 'lava' }
  return env
}

test('lava, still or flowing, shows 10 blocks out by its own glow in find and blockat, never behind a wall', async () => {
  const blockat = async (env) => {
    const { handle, res } = routeHandler('/blockat', { ...env, require })
    await handle({ query: { x: '10', y: '64', z: '0' } }, res)
    return res
  }
  for (const level of [0, 3]) {
    const open = lavaTunnel({ '10,64,0': level })
    assert.deepStrictEqual(runRoute('/find', { name: 'lava' }, open).blocks.map((b) => [b.name, b.pos.x]), [['lava', 10]], `level ${level}`)
    assert.strictEqual((await blockat(open)).body.name, 'lava', `level ${level}`)
    const walled = lavaTunnel({ '10,64,0': level }, { wall: true })
    assert.strictEqual(runRoute('/find', { name: 'lava' }, walled).count, 0, `level ${level} behind a wall`)
    const hidden = await blockat(walled)
    assert.match(hidden.error.message, UNSEEN)
    assert.strictEqual(hidden.body, undefined)
  }
})

test('find names lava in sight past more than 300 nearer cells of lava sealed in rock', () => {
  // A lit tunnel with lava at x 10, over a lake of lava sealed in rock from y 50 to 58.
  const lava = { '10,64,0': 0 }
  for (let x = -8; x <= 8; x++) for (let y = 50; y <= 58; y++) for (let z = -8; z <= 8; z++) lava[ck(x, y, z)] = 0
  const env = lavaTunnel(lava, { light: LIT })
  env.Date = { now: () => 0 }
  const at = env.bot.entity.position
  const sealed = Object.keys(lava).filter((k) => new Vec3(...k.split(',').map(Number)).distanceTo(at) < at.distanceTo(new Vec3(10, 64, 0)))
  assert.ok(sealed.length > 300, `control: ${sealed.length} sealed cells nearer`)
  assert.deepStrictEqual(runRoute('/find', { name: 'lava' }, env).blocks.map((b) => [b.pos.x, b.pos.y, b.pos.z]), [[10, 64, 0]])
})

// A lit tunnel along z 0 to x 20, with lava at each key of lava and air where pocket(x, y, z).
function lavaPockets (lava, pocket) {
  const cells = Object.fromEntries(Object.keys(lava).map((k) => [k, { ...LAVA, light: DARK }]))
  const open = (x, y, z) => (z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 20) || pocket(x, y, z)
  const env = sectionWorld(withCells(world({ open, light: () => LIT }), cells), Object.keys(lava))
  env.shared.mcData.blocksByName.lava = { id: LAVA.type, name: 'lava' }
  // A clock that stands still keeps the search budget from running out.
  env.Date = { now: () => 0 }
  return env
}
const nearer = (env, lava, target) => Object.keys(lava).filter((k) => k !== ck(target.x, target.y, target.z) &&
  new Vec3(...k.split(',').map(Number)).distanceTo(env.bot.entity.position) < env.bot.entity.position.distanceTo(target)).length

test('find names lava in sight past more than 256 nearer cells of lava under sealed air', () => {
  // Lava at x 12 in the tunnel, over a sheet of lava at y 62 under a sealed layer of air at y 63 that skips the tunnel floor.
  const target = new Vec3(12, 64, 0)
  const lava = { '12,64,0': 0 }
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) lava[ck(x, 62, z)] = 0
  const env = lavaPockets(lava, (x, y, z) => y === 63 && Math.abs(x) <= 12 && Math.abs(z) <= 12 && z !== 0)
  assert.ok(nearer(env, lava, target) > 256, `control: ${nearer(env, lava, target)} cells under sealed air nearer`)
  assert.deepStrictEqual(runRoute('/find', { name: 'lava' }, env).blocks.map((b) => [b.pos.x, b.pos.y, b.pos.z]), [[12, 64, 0]])
})

test('find names lava in sight past more than 4096 nearer cells of lava sealed in rock', () => {
  // Lava at x 20 in the tunnel, over a lake of lava sealed in rock from y 44 to 62.
  const target = new Vec3(20, 64, 0)
  const lava = { '20,64,0': 0 }
  for (let x = -16; x <= 16; x++) for (let y = 44; y <= 62; y++) for (let z = -16; z <= 16; z++) lava[ck(x, y, z)] = 0
  const env = lavaPockets(lava, () => false)
  assert.ok(nearer(env, lava, target) > 4096, `control: ${nearer(env, lava, target)} sealed cells nearer`)
  assert.deepStrictEqual(runRoute('/find', { name: 'lava' }, env).blocks.map((b) => [b.pos.x, b.pos.y, b.pos.z]), [[20, 64, 0]])
})

test('gaze names lava past the light on its way by its own glow, and a dark coal wall there stays unnamed', () => {
  // A dark tunnel north along x 0 to z -12, closed across at z -6 by block.
  const looking = (block) => {
    const env = world({ open: (x, y, z) => x === 0 && (y === 64 || y === 65) && z <= 0 && z >= -12, light: () => DARK })
    return gaze(withCells(env, { '0,64,-6': block, '0,65,-6': block })).reply
  }
  assert.match(JSON.stringify(looking({ ...LAVA, light: DARK }).surfaces), /lava/)
  assert.doesNotMatch(JSON.stringify(looking({ name: 'coal_ore', type: IDS.coal_ore, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], light: DARK })), /coal/)
})

// A coal-lined gallery at z, y 64, from x -half to half: coal under, over and on both sides of every open cell.
function coalGallery (ores, z, half) {
  for (let x = -half; x <= half; x++) for (const [y, dz] of [[63, 0], [65, 0], [64, 1], [64, -1]]) ores[ck(x, y, z + dz)] = 'coal_ore'
}

test('find runs a sight line only for a candidate with an open face within its light\'s reach', () => {
  // A dark tunnel at z 0 from x 0 to 3, and a lit gallery out of sight at z 40 from x -40 to 40.
  // Nearer than the lit gallery lie 325 sealed coal cells and a dark gallery at z 12 beyond its light's reach.
  const ores = {}
  const sealed = []
  for (let x = -6; x <= 6; x++) for (let y = 56; y <= 60; y++) for (let z = -6; z <= -2; z++) { ores[ck(x, y, z)] = 'coal_ore'; sealed.push(ck(x, y, z)) }
  coalGallery(ores, 12, 35)
  coalGallery(ores, 40, 40)
  const env = world({
    open: (x, y, z) => (z === 0 && x >= 0 && x <= 3 && (y === 64 || y === 65)) || (y === 64 && ((z === 12 && Math.abs(x) <= 35) || (z === 40 && Math.abs(x) <= 40))),
    ores,
    light: (x, z) => (z === 40 ? LIT : DARK)
  })
  const { sightCell } = loadBotFunctions(['sightCell'], { ...env })
  let lines = 0
  // A clock that stands still keeps the search budget from running out.
  const { findVisible } = loadBotFunctions(['findVisible'], { ...env, Date: { now: () => 0 }, sightCell: (...a) => { lines++; return sightCell(...a) } })
  assert.strictEqual(sealed.length, 325, 'control: sealed cells')
  assert.strictEqual(Object.keys(ores).length - sealed.length, 284 + 324, 'control: dark and lit gallery cells')
  assert.strictEqual(findVisible([IDS.coal_ore], 64, 10).length, 0)
  assert.strictEqual(lines, 324)
})

test('find stops its sight lines once they took 100 ms and names the hits it has, nearest first', () => {
  // A lit tunnel at z 0 from x 0 to 40 with coal in its floor at every x, each sight line taking 10 ms.
  const ores = {}
  for (let x = 0; x <= 40; x++) ores[ck(x, 63, 0)] = 'coal_ore'
  const env = world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 40 && (y === 64 || y === 65), ores, light: () => LIT })
  const { sightCell } = loadBotFunctions(['sightCell'], { ...env })
  let now = 0
  const { findVisible } = loadBotFunctions(['findVisible'], { ...env, Date: { now: () => now }, sightCell: (...a) => { now += 10; return sightCell(...a) } })
  assert.deepStrictEqual(Array.from(findVisible([IDS.coal_ore], 64, 100), (f) => f.pos.x), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('find marks its hits partial when its sight lines run out of time, and only then', () => {
  // The lit tunnel of the test above.
  const ores = {}
  for (let x = 0; x <= 40; x++) ores[ck(x, 63, 0)] = 'coal_ore'
  const env = world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 40 && (y === 64 || y === 65), ores, light: () => LIT })
  const { sightCell } = loadBotFunctions(['sightCell'], { ...env })
  let now = 0
  const slow = { ...env, Date: { now: () => now }, sightCell: (...a) => { now += 10; return sightCell(...a) } }
  const stopped = { ...env, Date: { now: () => 0 } }
  assert.strictEqual(Object.hasOwn(loadBotFunctions(['findVisible'], stopped).findVisible([IDS.coal_ore], 64, 100), 'partial'), false, 'control: a search that ends')
  assert.strictEqual(Object.hasOwn(loadBotFunctions(['findVisible'], slow).findVisible([IDS.coal_ore], 64, 5), 'partial'), false, 'control: a search that found its count')
  now = 0
  assert.strictEqual(loadBotFunctions(['findVisible'], slow).findVisible([IDS.coal_ore], 64, 100).partial, true)
  now = 0
  const reply = runRoute('/find', { name: 'coal', count: '50' }, slow)
  assert.strictEqual(reply.count, 10)
  assert.strictEqual(reply.partial, true)
  assert.match(reply.note, /stopped early/)
  assert.strictEqual(Object.hasOwn(runRoute('/find', { name: 'coal', count: '50' }, stopped), 'partial'), false, 'control: /find after a search that ends')
})

test('find names a lit coal in sight behind more than 256 nearer dark candidates with an open face', () => {
  // A tunnel at z 0 to x 40, dark until x 30, ending in coal at x 41, beside a dark gallery at z 4 from x -35 to 35 (284 cells, out of sight).
  const ores = { '41,65,0': 'coal_ore' }
  coalGallery(ores, 4, 35)
  const env = world({
    open: (x, y, z) => (z === 0 && x >= 0 && x <= 40 && (y === 64 || y === 65)) || (z === 4 && y === 64 && Math.abs(x) <= 35),
    ores,
    light: (x, z) => (z === 0 && x >= 30 ? LIT : DARK)
  })
  const { findVisible } = loadBotFunctions(['findVisible'], env)
  assert.strictEqual(Object.keys(ores).length, 285, 'control: more dark candidates than the cap')
  const found = findVisible([IDS.coal_ore], 64, 10)
  assert.strictEqual(found.length, 1)
  assert.strictEqual(found[0].pos.x, 41)
})

test('findVisible looks within maxDist of the point it is given, nearest the eye first, and sees what lies there however far the body stands from it', () => {
  // A lit tunnel along z 0 from x -6 to 12, coal in its floor at x -3, 3 and 9, the body at x 0.
  const ores = { '-3,63,0': 'coal_ore', '3,63,0': 'coal_ore', '9,63,0': 'coal_ore' }
  const env = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= -6 && x <= 12, ores, light: () => LIT })
  const { findVisible } = loadBotFunctions(['findVisible'], env)
  const xs = (found) => Array.from(found, (f) => f.pos.x).sort((a, b) => a - b)
  assert.deepStrictEqual(xs(findVisible([IDS.coal_ore], 4, 10)), [-3, 3], 'control: around the body')
  assert.deepStrictEqual(xs(findVisible([IDS.coal_ore], 4, 10, new Vec3(6, 64, 0))), [3, 9])
  assert.deepStrictEqual(xs(findVisible([IDS.coal_ore], 5, 1, new Vec3(7, 64, 0))), [3], 'the coal at x 9 lies nearer the point')
})

test('a mob shows only as far as the light on its body carries', () => {
  const seen = (x, light) => {
    const env = tunnel(20, light)
    const fill = { cells: new Set(Array.from({ length: 20 }, (_, i) => ck(i, 64, 0))) }
    const { entityPerceptible } = loadBotFunctions(['entityPerceptible'], env)
    return entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(x + 0.5, 64, 0.5), metadata: [0] }, fill)
  }
  assert.strictEqual(seen(4, 0), true, 'light 0, 4 blocks out')
  assert.strictEqual(seen(5, 0), false, 'light 0, 5 blocks out')
  assert.strictEqual(seen(4, 1), true, 'light 1, 4 blocks out')
  assert.strictEqual(seen(5, 1), false, 'light 1, 5 blocks out')
  assert.strictEqual(seen(15, 7), true, 'light 7, 15 blocks out')
})

test('a mob on open ground at midnight shows 20 blocks out', () => {
  const seen = (timeOfDay) => {
    const env = world({ open: (x, y) => y >= 64, light: () => 0, skyLight: () => 15, timeOfDay })
    const { entityPerceptible } = loadBotFunctions(['entityPerceptible'], env)
    return entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(20.5, 64, 0.5), metadata: [0] }, { cells: new Set() })
  }
  assert.strictEqual(seen(NOON), true, 'control: noon')
  assert.strictEqual(seen(MIDNIGHT), true)
})

test('the combat scan tracks an unconfirmed zombie 20 blocks out on open ground at midnight, never one past 24 or 5 out in the dark', () => {
  const tracked = (x, timeOfDay, sky = 15) => {
    const env = world({ open: (cx, y) => y >= 64, light: () => 0, skyLight: () => sky, timeOfDay })
    env.bot.entities = { 9: { id: 9, type: 'hostile', name: 'zombie', position: new Vec3(x + 0.5, 64, 0.5), metadata: [0] } }
    Object.assign(env, {
      fight: { stance: 'guard', threatDebugUntil: 0 },
      STANCES,
      AGGRO_CONFIRMED: new Map(),
      expireConfirmed,
      bunker: { building: false },
      holdRun: { on: false },
      console: { log () {} },
      liveEntities: () => Object.values(env.bot.entities),
      mobClass: (e) => (e.name === 'zombie' ? 'hostile' : 'other'),
      airFlood: () => ({ cells: new Set() }),
      entityEngageable: () => true,
      inMeleeReach: () => false,
      perchStrike: () => false,
      emitEvent () {},
      ...Object.fromEntries(['CONFIRMED_HORIZON', 'CONFIRMED_MS', 'CONFIRMED_COOL_MS'].map((name) => [name, botConstant(name)]))
    })
    loadBotFunctions(['entityPerceptible'], env)
    const combat = combatReflexIn(env)
    combat.check(env.bot)
    return combat._seenAt.has(9) && combat._hist.has(9)
  }
  assert.strictEqual(tracked(20, NOON), true, 'control: noon')
  assert.strictEqual(tracked(20, MIDNIGHT), true)
  assert.strictEqual(tracked(25, MIDNIGHT), false, 'past the 24-block horizon')
  assert.strictEqual(tracked(4, NOON, 0), true, 'control: light 0, 4 blocks out')
  assert.strictEqual(tracked(5, NOON, 0), false, 'light 0, 5 blocks out')
})

test('a mob standing on soul sand in the noon sun shows 10 blocks out', () => {
  // Open ground at y 64 under the sky, the zombie 10 out with its feet inside the soul sand cell, which holds no light.
  const seen = (floor) => {
    const plain = world({ open: (x, y) => y >= 64, light: () => 0, skyLight: () => 15 })
    const env = floor ? withCells(plain, { '10,64,0': { name: 'soul_sand', boundingBox: 'block', light: 0 } }) : plain
    const { entityPerceptible } = loadBotFunctions(['entityPerceptible'], env)
    return entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(10.5, floor ? 64.875 : 64, 0.5), metadata: [0] }, { cells: new Set() })
  }
  assert.strictEqual(seen(false), true, 'control: on open ground')
  assert.strictEqual(seen(true), true)
})

test('a drop on a bottom slab or a carpet in a lit room shows, behind a wall it does not', () => {
  // The live slab room: floor cells at y 150 of height top, the body on the slabs, the drop where the 1.21 client
  // placed it, 0.15625 below the floor surface.
  const seen = (top, wall = false) => {
    const room = world({ open: (x, y, z) => x >= -21 && x <= -12 && z >= 9 && z <= 18 && y >= 150 && y <= 154 && !(wall && x === -17 && y > 150), light: () => LIT })
    const base = room.bot.blockAt
    room.bot.blockAt = (pos) => {
      const b = base(pos)
      return b.name === 'air' && b.position.y === 150 ? { ...b, name: 'floor', boundingBox: 'block', shapes: [[0, 0, 0, 1, top, 1]], light: 0 } : b
    }
    room.bot.entity.position = new Vec3(-15.5, 150 + top, 13.5)
    const { entityPerceptible } = loadBotFunctions(['entityPerceptible'], room)
    return entityPerceptible({ type: 'object', name: 'item', position: new Vec3(-18.125, 150 + top - 0.15625, 13.21875), metadata: [0] }, { cells: new Set() })
  }
  assert.strictEqual(seen(1), true, 'control: on a full floor')
  assert.strictEqual(seen(0.5), true, 'bottom slab')
  assert.strictEqual(seen(0.0625), true, 'carpet')
  assert.strictEqual(seen(0.5, true), false, 'bottom slab behind a wall')
  assert.strictEqual(seen(1, true), false, 'control: full floor behind a wall')
})

// losClear along x from 0.5 to 4.5 in a lit corridor, past cell at 2,64,0.
const rayPast = (cell, height = 64.5, depth = 0.5) => {
  const corridor = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 5, light: () => LIT })
  const env = cell ? withCells(corridor, { '2,64,0': { boundingBox: 'block', light: LIT, ...cell } }) : corridor
  const { losClear } = loadBotFunctions(['losClear'], env)
  return losClear(new Vec3(0.5, height, depth), new Vec3(4.5, height, depth))
}

test('a ray through the top of soul sand, mud or honey is blocked, over a dirt path it passes', () => {
  assert.strictEqual(rayPast(null, 64.95), true, 'control: open corridor')
  assert.strictEqual(rayPast({ name: 'soul_sand', shapes: [[0, 0, 0, 1, 0.875, 1]] }, 64.95), false, 'soul_sand')
  assert.strictEqual(rayPast({ name: 'mud', shapes: [[0, 0, 0, 1, 0.875, 1]] }, 64.95), false, 'mud')
  assert.strictEqual(rayPast({ name: 'honey_block', shapes: [[0.0625, 0, 0.0625, 0.9375, 0.9375, 0.9375]] }, 64.95), false, 'honey_block')
  assert.strictEqual(rayPast({ name: 'dirt_path', shapes: [[0, 0, 0, 1, 0.9375, 1]] }, 64.97), true, 'dirt_path')
})

test('snow blocks a ray below its rendered top, powder snow across its cell', () => {
  // The 1.21.11 snow states: boundingBox empty, the collision box a layer below the rendered top.
  const snow = (layers) => ({ name: 'snow', boundingBox: 'empty', shapes: layers > 1 ? [[0, 0, 0, 1, (layers - 1) / 8, 1]] : [], getProperties: () => ({ layers: String(layers) }) })
  assert.strictEqual(rayPast(snow(1), 64.2), true, '1 layer: above it')
  assert.strictEqual(rayPast(snow(1), 64.1), false, '1 layer: through it')
  assert.strictEqual(rayPast(snow(4), 64.55), true, '4 layers: above them')
  assert.strictEqual(rayPast(snow(4), 64.45), false, '4 layers: through them')
  assert.strictEqual(rayPast(snow(8), 64.95), false, '8 layers: at the top')
  assert.strictEqual(rayPast(snow(8), 64.05), false, '8 layers: at the bottom')
  assert.strictEqual(rayPast({ name: 'powder_snow', boundingBox: 'empty', shapes: [] }), false, 'powder_snow')
})

test('glass and leaves block a ray', () => {
  assert.strictEqual(rayPast(null), true, 'control: open corridor')
  for (const name of ['glass', 'oak_leaves']) assert.strictEqual(rayPast({ name, shapes: [[0, 0, 0, 1, 1, 1]] }), false, name)
})

test('a glass pane, iron bars and a fence gate block a ray by their shapes', () => {
  const post = [[0.4375, 0, 0.4375, 0.5625, 1, 0.5625]]
  for (const name of ['glass_pane', 'iron_bars']) {
    assert.strictEqual(rayPast({ name, shapes: post }, 64.5, 0.2), true, `${name}: past the post`)
    assert.strictEqual(rayPast({ name, shapes: post }), false, `${name}: through the post`)
  }
  assert.strictEqual(rayPast({ name: 'oak_fence_gate', shapes: [] }), true, 'an open fence gate')
  assert.strictEqual(rayPast({ name: 'oak_fence_gate', shapes: [[0.375, 0, 0, 0.625, 1.5, 1]] }), false, 'a closed fence gate')
})

test('a ray over a fence post passes, through the post it is blocked', () => {
  // The fence collides up to 1.5, the post shows only 1 high.
  const fence = { name: 'oak_fence', shapes: [[0.375, 0, 0.375, 0.625, 1.5, 0.625]] }
  assert.strictEqual(rayPast(fence, 64.5), false, 'through the post')
  assert.strictEqual(rayPast(fence, 64.95), false, 'just under the post top')
  // Descends from 65.9 to 64.3 and clears the post top by 0.05 at x 2.625, then enters the post cell beside it.
  const corridor = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 5, light: () => LIT })
  const { losClear } = loadBotFunctions(['losClear'], withCells(corridor, { '2,64,0': { boundingBox: 'block', light: LIT, ...fence } }))
  assert.strictEqual(losClear(new Vec3(0.5, 65.9, 0.5), new Vec3(4.5, 64.3, 0.5)), true, 'over the post, through its cell')
})

test('a ray through the arm of a piston head above its cell is blocked', () => {
  // The extended head faces up: a plate and an arm that collides and shows up to 1.25.
  const head = { name: 'piston_head', shapes: [[0, 0, 0, 1, 0.25, 1], [0.375, 0.25, 0.375, 0.625, 1.25, 0.625]] }
  // Same descent as over the fence post: 65.15 to 65.05 across the arm at x 2.375 to 2.625, then into the piston cell.
  const corridor = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 5, light: () => LIT })
  const { losClear } = loadBotFunctions(['losClear'], withCells(corridor, { '2,64,0': { boundingBox: 'block', light: LIT, ...head } }))
  assert.strictEqual(losClear(new Vec3(0.5, 65.9, 0.5), new Vec3(4.5, 64.3, 0.5)), false, 'through the arm')
})

test('a mob behind a closed door is out of sight, behind an open one in sight', () => {
  // A lit corridor along x on y 64-65 with the door at x 4 and the zombie at x 6.
  const seen = (name, open) => {
    const door = { name, boundingBox: 'block', light: LIT, getProperties: () => ({ open }) }
    const corridor = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 8, light: () => LIT })
    const env = withCells(corridor, { '4,64,0': door, '4,65,0': door })
    const { airFlood, entityPerceptible } = loadBotFunctions(['airFlood', 'entityPerceptible'], env)
    return entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(6.5, 64, 0.5), metadata: [0] }, airFlood({ radius: 28, cap: 15000 }))
  }
  for (const name of ['oak_door', 'oak_fence_gate']) {
    assert.strictEqual(seen(name, true), true, `control: an open ${name}`)
    assert.strictEqual(seen(name, false), false, name)
  }
})

// A lit tunnel from the body east to x 4, south to z 6, east to x 10 and north back to its end at 10,64,0:
// 22 cells by the walk, 10 by the eye with rock between.
const windingOpen = (x, y, z) => (y === 64 || y === 65) &&
  ((z === 0 && x >= 0 && x <= 4) || (x === 4 && z >= 0 && z <= 6) || (z === 6 && x >= 4 && x <= 10) || (x === 10 && z >= 0 && z <= 6))

test('entities name a lit mob down a winding tunnel only once the bot has seen the tunnel', () => {
  const listed = (seen) => {
    const env = world({ open: windingOpen, light: () => LIT })
    if (seen) for (let x = 0; x <= 10; x++) for (let z = 0; z <= 6; z++) for (const y of [64, 65]) if (windingOpen(x, y, z)) env.SEEN.add(ck(x, y, z))
    env.bot.entities = { 1: { id: 1, type: 'hostile', name: 'zombie', position: new Vec3(10.5, 64, 0.5), metadata: [0] } }
    Object.assign(env, { staleEntities: new Set(), round: (v) => v, reflexes: [] })
    loadBotFunctions(['airFlood', 'knownCell'], env)
    env.reflexes.push(combatReflexIn(env))
    return runRoute('/entities', {}, env)
  }
  assert.deepStrictEqual(listed(true).entities.map((e) => e.name), ['zombie'], 'control: the tunnel seen')
  const unseen = listed(false)
  assert.strictEqual(unseen.count, 0)
  assert.doesNotMatch(JSON.stringify(unseen), /zombie|10\.5/)
})

test('a mob is heard through shared known air within 20 blocks, beyond only on a clear eye ray', () => {
  // A seen lit tunnel east to x 4, south to z 6, east to x far and north back to the zombie at far,64,0,
  // far blocks from the body with rock between, or a straight seen lit corridor to it.
  const perceptible = (far, straight) => {
    const open = straight
      ? (x, y, z) => (y === 64 || y === 65) && z === 0 && x >= 0 && x <= far
      : (x, y, z) => (y === 64 || y === 65) &&
        ((z === 0 && x >= 0 && x <= 4) || (x === 4 && z >= 0 && z <= 6) || (z === 6 && x >= 4 && x <= far) || (x === far && z >= 0 && z <= 6))
    const env = world({ open, light: () => LIT })
    for (let x = 0; x <= far; x++) for (let z = 0; z <= 6; z++) for (const y of [64, 65]) if (open(x, y, z)) env.SEEN.add(ck(x, y, z))
    env.reflexes = []
    loadBotFunctions(['airFlood', 'knownCell', 'entityPerceptible'], env)
    const combat = combatReflexIn(env)
    return env.entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(far + 0.5, 64, 0.5), metadata: [0] }, combat.fairFill(env.bot))
  }
  assert.strictEqual(perceptible(18, false), true, 'control: 18 blocks through the tunnel')
  assert.strictEqual(perceptible(25, false), false, '25 blocks through the tunnel')
  assert.strictEqual(perceptible(25, true), true, '25 blocks down a straight corridor')
})

test('a mob is heard through a door seen before only while the door is in sight, lit or dark', () => {
  // A seen lit corridor along x on y 64-65 with the door at x 4 and the zombie at x 6. No eye ray passes the door.
  // sight is 'lit', 'dark' or 'none' for the door cells.
  const perceptible = (open, sight) => {
    const door = { name: 'oak_door', boundingBox: 'block', light: LIT, getProperties: () => ({ open }) }
    const corridor = (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 8
    const env = withCells(world({ open: corridor, light: () => LIT }), { '4,64,0': door, '4,65,0': door })
    for (let x = 0; x <= 8; x++) for (const y of [64, 65]) env.SEEN.add(ck(x, y, 0))
    Object.assign(env, { reflexes: [], seenNow: (p) => sight === 'lit' || p.x !== 4, seesShape: (p) => sight !== 'none' || p.x !== 4 })
    loadBotFunctions(['airFlood', 'knownCell', 'entityPerceptible'], env)
    const combat = combatReflexIn(env)
    return env.entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(6.5, 64, 0.5), metadata: [0] }, combat.fairFill(env.bot))
  }
  assert.strictEqual(perceptible(true, 'lit'), true, 'control: an open door in sight')
  assert.strictEqual(perceptible(false, 'lit'), false, 'control: a closed door in sight')
  assert.strictEqual(perceptible(true, 'dark'), true, 'an open door in dark sight')
  assert.strictEqual(perceptible(false, 'dark'), false, 'a closed door in dark sight')
  assert.strictEqual(perceptible(true, 'none'), false, 'a door opened out of sight')
  assert.strictEqual(perceptible(false, 'none'), false, 'a door closed out of sight')
})

test('collect finds a drop in sight in a lit room, never one around the corner', () => {
  // A lit room east along z 0 to x 4 that turns south at x 4 to z 4.
  const drop = (x, y, z) => {
    const env = world({ open: (cx, cy, cz) => (cy === 64 || cy === 65) && ((cz === 0 && cx >= 0 && cx <= 4) || (cx === 4 && cz >= 0 && cz <= 4)), light: () => LIT })
    const item = { id: 1, name: 'item', position: new Vec3(x, y, z) }
    env.bot.entities = { 1: item }
    env.staleEntities = new Set()
    return loadBotFunctions(['nearestDrop'], env).nearestDrop(8, new Set()) === item
  }
  assert.strictEqual(drop(3.5, 64, 0.5), true, 'control: in sight')
  assert.strictEqual(drop(3.5, 63.85, 0.5), true, 'in sight, sunk into the floor')
  assert.strictEqual(drop(4.5, 64, 3.5), false)
})

test('the veins of scene name ore in lit sight, never ore around a corner or in the dark', () => {
  const veins = (light, at) => {
    const env = { ...cave(light, at), VEIN_SENSE_R: botConstant('VEIN_SENSE_R'), VEIN_SCAN_MS: botConstant('VEIN_SCAN_MS') }
    return loadBotFunctions(['veinScan'], env).veinScan()
  }
  assert.strictEqual(veins(LIT), 'coal W ~1', 'control: in sight')
  assert.strictEqual(veins(DARK, FAR_END), null)
})

test('the ore callout announces ore in lit sight, never ore around a corner or in the dark', () => {
  const callouts = (light, at) => {
    const events = []
    const env = { ...cave(light, at), ORE_IDS: [1, 2], ORE_ANNOUNCED: new Map(), sameVein, emitEvent: (kind, msg) => events.push(msg) }
    loadBotFunctions(['oreCallout'], env).oreCallout()
    return events
  }
  const lit = callouts(LIT)
  assert.deepStrictEqual(lit.map((e) => e.split(' ')[0]), ['coal_ore'], 'control: in sight')
  hidden(lit)
  assert.deepStrictEqual(callouts(DARK, FAR_END), [])
})

test('section draws the room it sees and leaves the cave around the corner unseen', () => {
  const env = { ...cave(LIT), sectionColumns, floorPhrase }
  const body = runRoute('/section', { dir: 'e' }, env)
  assert.deepStrictEqual(body.ores.map((o) => o.name), ['coal'], 'control: in sight')
  hidden(body)
  // Columns d -2..len along y 65: the coal at d -1, the room to d 5, the wall at d 6, the cave beyond.
  const row = body.grid.split('\n').find((r) => r.startsWith('y 65')).slice(5)
  assert.strictEqual(row.slice(0, 9), '?*@     #', 'control: the room and its walls')
  assert.strictEqual(row.slice(9, 13), '????', 'the cave at d 7..10')
  assert.match(body.summary, /sealed from d6/)
})

test('section in total darkness names no ore and draws the cells past four blocks as dark shapes', () => {
  const body = runRoute('/section', { dir: 'w' }, { ...cave(DARK, FAR_END), sectionColumns, floorPhrase })
  assert.deepStrictEqual(body.ores, [])
  // Columns d -2..len west along y 65: the wall at d -1, the room at d 1..5, the coal at d 6.
  const row = body.grid.split('\n').find((r) => r.startsWith('y 65')).slice(5)
  assert.strictEqual(row.slice(0, 9), '?#@    :%')
})

test('section draws a cell seen before and out of sight now as unseen, whatever it holds now', () => {
  // Stone laid at 0,65,0, the room's west end, after the bot saw that end lit.
  const section = (light, seen) => {
    const env = cave(light, FAR_END)
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (p.x === 0 && p.y === 65 && p.z === 0 ? { ...base(p), name: 'stone', type: IDS.stone, boundingBox: 'block', light: 0 } : base(p))
    if (seen) for (let x = -1; x <= 0; x++) for (let y = 63; y <= 66; y++) env.SEEN.add(ck(x, y, 0))
    return runRoute('/section', { dir: 'w' }, { ...env, sectionColumns, floorPhrase })
  }
  const row = (body) => body.grid.split('\n').find((r) => r.startsWith('y 65')).slice(5)
  assert.strictEqual(row(section(LIT, false))[7], '#', 'control: the stone in sight')
  assert.deepStrictEqual(section(DARK, true), section(DARK, false))
})

test('scene names the block ahead within four blocks in total darkness as in the light', () => {
  const ahead = (light) => {
    const env = world({
      open: (x, y, z) => x === 0 && (y === 64 || y === 65) && z <= 0 && z >= -2,
      ores: { '0,65,-3': 'coal_ore' },
      light: () => light
    })
    const scene = JSON.parse(summaries(env)[0])
    return [scene.summary.match(/Ahead: [^.]*\./)[0], scene.ahead]
  }
  assert.strictEqual(ahead(LIT)[0], 'Ahead: coal_ore @3.', 'control: in sight')
  assert.deepStrictEqual(ahead(DARK), ahead(LIT))
})

test('scene names the block ahead only in sight, and reads a cell hidden by water the same whatever it holds', () => {
  // The body faces north-west, toward -3,65,-3.
  const ahead = (flooded, coal) => {
    const env = world({
      open: (x, y, z) => x >= -4 && x <= 1 && z >= -4 && z <= 1 && (y === 64 || y === 65),
      ores: coal ? { '-3,65,-3': 'coal_ore' } : {},
      light: () => LIT
    })
    env.bot.entity.yaw = Math.PI / 4
    const base = env.bot.blockAt
    // The sight line to -3,65,-3 crosses five water cells.
    if (flooded) env.bot.blockAt = (p) => { const b = base(p); return b.name === 'air' ? { ...b, name: 'water', boundingBox: 'empty', shapes: [], getProperties: () => ({}) } : b }
    const scene = JSON.parse(summaries(env)[0])
    return [scene.summary.match(/Ahead: [^.]*\./)[0], scene.ahead]
  }
  assert.strictEqual(ahead(false, true)[0], 'Ahead: coal_ore @4.', 'control: in sight')
  const past = ahead(true, true)
  assert.doesNotMatch(JSON.stringify(past), /coal/)
  assert.strictEqual(past[0], 'Ahead: unseen @4.')
  assert.deepStrictEqual(ahead(true, false), past, 'water past the flood reads like ore')
})

// A corridor at z 0, y 64..65 east from x 0 to 9 at light level light, or with bend, a room at
// x 0..3 and a lit passage on south at x 3 from z 1 to 9.
function corridor (light, bend = false) {
  const open = (x, y, z) => (y === 64 || y === 65) &&
    (bend ? (z === 0 && x >= 0 && x <= 3) || (x === 3 && z >= 1 && z <= 9) : z === 0 && x >= 0 && x <= 9)
  return world({ open, light: (x, z) => (z >= 1 ? 15 : light) })
}

test('passages gives an exit in sight, lit or dark, never one around a corner', () => {
  const passages = (env) => runRoute('/passages', { radius: '8' }, env)
  const straight = passages(corridor(LIT))
  assert.match(straight.summary, /^air continues E \(around y64–65, walk-to 8,6[45],0\)$/, 'control: in sight')
  const bent = passages(corridor(LIT, true))
  assert.strictEqual(bent.summary, 'no exit in sight within 8 blocks')
  assert.deepStrictEqual(bent.exits, {})
  // A walk plans through no dark cell.
  assert.strictEqual(passages(corridor(DARK)).summary, 'air continues E (around y64–65)')
})

// The bent corridor of corridor(), every cell dark.
const darkBend = () => world({ open: (x, y, z) => (y === 64 || y === 65) && ((z === 0 && x >= 0 && x <= 3) || (x === 3 && z >= 1 && z <= 9)), light: () => DARK })

test('passages gives no exit at a seen cell that only an unseen dark stretch reaches', () => {
  const env = darkBend()
  env.SEEN.add(ck(3, 64, 8)).add(ck(3, 65, 8))
  const body = runRoute('/passages', { radius: '8' }, env)
  assert.strictEqual(body.summary, 'no exit in sight within 8 blocks')
  assert.deepStrictEqual(body.exits, {})
})

test('passages calls a pocket closed only when the bot has seen its walls or sees their shape', () => {
  const room = () => world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 3 && (y === 64 || y === 65), light: () => DARK })
  const seen = room()
  for (let x = -1; x <= 4; x++) for (let y = 63; y <= 66; y++) for (let z = -1; z <= 1; z++) seen.SEEN.add(ck(x, y, z))
  assert.match(runRoute('/passages', { radius: '8' }, seen).summary, /^closed pocket/, 'control: every wall seen')
  assert.match(runRoute('/passages', { radius: '8' }, room()).summary, /^closed pocket/, 'every wall in sight, dark')
  // The room with a dark arm south at x 3 to z 3, its far walls around the corner.
  const arm = world({ open: (x, y, z) => (y === 64 || y === 65) && ((z === 0 && x >= 0 && x <= 3) || (x === 3 && z >= 1 && z <= 3)), light: () => DARK })
  assert.strictEqual(runRoute('/passages', { radius: '8' }, arm).summary, 'no exit in sight within 8 blocks')
})

// A dug staircase 1 wide and 3 high at z 0 east from x 0, its floor rising by rise a cell from x 1 to 8 and level
// from there to x 14, with room a 5-high room at x -3..0, z -2..2 around its top. The bot has seen every block
// within 1 of them but hide.
function staircase (rise, { light = LIT, hide = null, room = false } = {}) {
  const feet = (x) => 64 + rise * Math.min(x, 8)
  const inRoom = (x, y, z) => room && x >= -3 && x <= 0 && Math.abs(z) <= 2 && y >= 64 && y <= 68
  const env = world({ open: (x, y, z) => inRoom(x, y, z) || (z === 0 && x >= 0 && x <= 14 && y >= feet(x) && y <= feet(x) + 2), light: () => light })
  for (let x = -4; x <= 15; x++) for (let y = 50; y <= 80; y++) for (let z = -3; z <= 3; z++) if (ck(x, y, z) !== hide) env.SEEN.add(ck(x, y, z))
  return env
}
const stairExits = (env) => runRoute('/passages', { radius: '12' }, env)

test('passages says which way a dug staircase slopes', () => {
  const down = stairExits(staircase(-1))
  assert.strictEqual(down.exits.E.slope, 'down')
  assert.strictEqual(down.summary, 'air continues E sloping down (around y56–58, walk-to 12,56,0)')
  const up = stairExits(staircase(1))
  assert.strictEqual(up.exits.E.slope, 'up')
  assert.strictEqual(up.summary, 'air continues E sloping up (around y72–74, walk-to 12,72,0)')
})

test('passages says a dug staircase slopes when it starts in a room taller than its steps', () => {
  assert.strictEqual(stairExits(staircase(-1, { room: true })).exits.E.slope, 'down')
})

test('passages gives no slope to a level corridor or a hillside under the open sky', () => {
  assert.strictEqual(stairExits(staircase(-1)).exits.E.slope, 'down', 'control: a dug staircase')
  const level = runRoute('/passages', { radius: '8' }, corridor(LIT))
  assert.ok(level.exits.E && !('slope' in level.exits.E))
  const hillside = world({ open: (x, y, z) => Math.abs(z) <= 3 && y >= 64 - Math.min(Math.max(x, 0), 8), light: () => LIT, skyLight: () => 15 })
  hillside.bot.registry = REGISTRY
  const hill = runRoute('/passages', { radius: '8' }, hillside)
  assert.ok(hill.exits.E, 'the hillside leads east')
  assert.ok(Object.values(hill.exits).every((g) => !('slope' in g)))
  assert.doesNotMatch(hill.summary, /sloping/)
})

test('passages gives no slope to a staircase with a floor block the bot has not seen', () => {
  const remembered = (hide) => stairExits(staircase(-1, { light: DARK, hide })).exits.E
  assert.strictEqual(remembered(null).slope, 'down', 'control: every block seen')
  const hidden = remembered(ck(4, 59, 0))
  assert.ok(hidden && !('slope' in hidden))
})

// A lit corridor along z 0 and a dark tunnel north off it at x 0 to z end, with blocks ('x,y,z' -> name) in its walls.
const sideTunnel = (end, blocks = {}) => world({
  open: (x, y, z) => (y === 64 || y === 65) && ((z === 0 && Math.abs(x) <= 9) || (x === 0 && z < 0 && z >= end)),
  ores: blocks,
  light: (x, z) => (z < 0 ? DARK : LIT)
})
const sectionNorth = (env) => runRoute('/section', { dir: 'n' }, { ...env, sectionColumns, floorPhrase })

test('a dark side tunnel off a lit corridor shows as an opening in passages and section', () => {
  const exits = runRoute('/passages', { radius: '8' }, sideTunnel(-20)).exits
  assert.deepStrictEqual(Object.keys(exits).sort(), ['E', 'N', 'W'])
  assert.deepStrictEqual([exits.N.loY, exits.N.hiY, exits.N.sample], [64, 65, undefined])
  const section = sectionNorth(sideTunnel(-20))
  assert.match(section.summary, /floor: level d0–16; headroom 2; passage continues past d16\.$/)
})

test('a dark wall in sight reads as solid', () => {
  const section = sectionNorth(sideTunnel(-5))
  assert.match(section.summary, /sealed from d6\.$/)
  // Columns d -2..len north along y 65: the corridor's far wall, the body, the tunnel to d 5, its end wall at d 6.
  const row = section.grid.split('\n').find((r) => r.startsWith('y 65')).slice(5)
  assert.strictEqual(row.slice(0, 10), '?#@    :%?')
})

test('an unlit ore and an unlit block stay unnamed in every reply, the tunnel reading the same without them', async () => {
  // Diamond in the end wall of the dark tunnel at 0,65,-6 and a chest in its side wall at 1,64,-5.
  const stocked = () => sideTunnel(-5, { '0,65,-6': 'diamond_ore', '1,64,-5': 'chest' })
  const leak = /diamond|chest|"x":0,"y":65,"z":-6|"x":1,"y":64,"z":-5/
  const replies = (env) => [sectionNorth(env), runRoute('/passages', { radius: '8' }, env), summaries(env)]
  const dark = replies(stocked())
  assert.doesNotMatch(JSON.stringify(dark), leak)
  assert.deepStrictEqual(dark, replies(sideTunnel(-5)))
  assert.strictEqual(runRoute('/find', { name: 'diamond' }, stocked()).count, 0)
  assert.strictEqual(loadBotFunctions(['veinScan'], { ...stocked(), VEIN_SENSE_R: botConstant('VEIN_SENSE_R'), VEIN_SCAN_MS: botConstant('VEIN_SCAN_MS') }).veinScan(), null)
  const events = []
  loadBotFunctions(['oreCallout'], { ...stocked(), ORE_IDS: [4], ORE_ANNOUNCED: new Map(), sameVein, emitEvent: (kind, msg) => events.push(msg) }).oreCallout()
  assert.deepStrictEqual(events, [])
  for (const at of [{ x: '0', y: '65', z: '-6' }, { x: '1', y: '64', z: '-5' }]) {
    const { handle, res } = routeHandler('/blockat', { ...stocked(), require })
    await handle({ query: at }, res)
    assert.match(res.error.message, UNSEEN)
    assert.strictEqual(res.body, undefined)
    assert.doesNotMatch(res.error.message, leak)
  }
})

// A dark room at x 0..5 behind a closed door at x 6 and a dark corridor to x 14, with water at 5,64,0 when water is set.
function doorRoom (door, water) {
  const env = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 14 && x !== 6, light: () => DARK })
  const base = env.bot.blockAt
  env.bot.blockAt = (pos) => {
    const b = base(pos)
    const { x, y, z } = b.position
    if (x === 6 && z === 0 && (y === 64 || y === 65)) return { ...b, name: door, getProperties: () => ({ open: false }) }
    if (water && x === 5 && y === 64 && z === 0) return { ...b, name: 'water', boundingBox: 'empty', shapes: [], getProperties: () => ({}) }
    return b
  }
  return env
}

test('a dark door and dark water read the same whatever their kind', () => {
  const replies = (env) => [runRoute('/section', { dir: 'e' }, { ...env, sectionColumns, floorPhrase }), runRoute('/passages', { radius: '8' }, env)]
  const iron = replies(doorRoom('iron_door', false))
  assert.deepStrictEqual(replies(doorRoom('oak_door', false)), iron)
  assert.deepStrictEqual(replies(doorRoom('iron_door', true)), iron)
})

// A room at x 0..3 with the body at x = at and a passage south at x 3 from z 1, every block seen lit before and light
// on it now. A door or gate of kind at 3,64..65,5 leads on to z 9, a trapdoor of kind at 3,63,4 covers a shaft down
// to y 54, no kind leaves the passage open to z 9.
function doorBeyond (kind, open, at, light = LIT) {
  const trapdoor = !!kind && kind.endsWith('_trapdoor')
  const env = world({
    open: (x, y, z) => ((y === 64 || y === 65) && ((z === 0 && x >= 0 && x <= 3) || (x === 3 && z >= 1 && z <= (trapdoor ? 4 : 9)))) ||
      (trapdoor && x === 3 && z === 4 && y >= 54 && y <= 62),
    light: () => light,
    at
  })
  const base = env.bot.blockAt
  const panel = (x, y, z) => x === 3 && (trapdoor ? y === 63 && z === 4 : z === 5 && (y === 64 || y === 65))
  if (kind) {
    env.bot.blockAt = (pos) => {
      const b = base(pos)
      const { x, y, z } = b.position
      return panel(x, y, z) ? { ...b, name: kind, getProperties: () => ({ open }) } : b
    }
  }
  for (let x = -1; x <= 5; x++) for (let y = 50; y <= 67; y++) for (let z = -1; z <= 10; z++) env.SEEN.add(ck(x, y, z))
  return env
}

test('passages walks a wooden door or gate out of sight, an iron door or trapdoor there reads the same whatever its kind or state', () => {
  const passages = (kind, open, at = 0) => runRoute('/passages', { radius: '8' }, doorBeyond(kind, open, at))
  const remembered = passages(null, false)
  assert.match(remembered.summary, /^air continues S /, 'control: the remembered passage')
  assert.match(passages('iron_door', true, 3).summary, /^air continues S /, 'control: an open door in sight')
  assert.match(passages('iron_door', false, 3).summary, /^closed pocket/, 'control: a shut door in sight')
  assert.strictEqual(passages('iron_trapdoor', true, 3).summary, 'air continues DOWN past -8', 'control: an open trapdoor in sight')
  assert.match(passages('iron_trapdoor', false, 3).summary, /^closed pocket/, 'control: a shut trapdoor in sight')
  for (const kind of ['oak_door', 'oak_fence_gate']) for (const open of [false, true]) assert.deepStrictEqual(passages(kind, open), remembered, `${kind} open ${open}`)
  for (const [first, ...rest] of [['iron_door'], ['iron_trapdoor', 'oak_trapdoor']]) {
    const shut = passages(first, false)
    assert.strictEqual(shut.summary, 'no exit in sight within 8 blocks', first)
    for (const kind of [first, ...rest]) for (const open of [false, true]) assert.deepStrictEqual(passages(kind, open), shut, `${kind} open ${open}`)
  }
})

test('passages reads a shut iron door or trapdoor seen lit before by its shape in dark sight', () => {
  const passages = (kind, open) => runRoute('/passages', { radius: '8' }, doorBeyond(kind, open, 3, DARK))
  assert.match(passages('iron_door', true).summary, /^air continues S /, 'control: an open door in dark sight')
  assert.strictEqual(passages('iron_trapdoor', true).summary, 'air continues DOWN past -8', 'control: an open trapdoor in dark sight')
  assert.match(passages('iron_door', false).summary, /^closed pocket/)
  assert.match(passages('iron_trapdoor', false).summary, /^closed pocket/)
})

// Which of eight one-second ticks run the ore sweep, the body stepping east each tick when moving.
function oreSweeps (env, moving) {
  const swept = []
  let tick = 0
  const { oreTick } = loadBotFunctions(['oreTick'], { ...env, ORE_SWEEP: botConstant('ORE_SWEEP'), oreCallout: () => swept.push(tick) })
  for (tick = 1; tick <= 8; tick++) {
    if (moving) env.bot.entity.position = env.bot.entity.position.offset(1, 0, 0)
    oreTick()
  }
  return swept
}

test('the ore sweep runs each second while the body moves underground, every fourth second otherwise', () => {
  assert.deepStrictEqual(oreSweeps(tunnel(30, LIT), true), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepStrictEqual(oreSweeps(tunnel(30, LIT), false), [1, 5])
  const plain = world({ open: (x, y) => y >= 64, light: () => LIT, skyLight: () => 15 })
  plain.bot.registry = REGISTRY
  assert.deepStrictEqual(oreSweeps(plain, true), [4, 8])
})

const FULL_REGISTRY = require('prismarine-registry')('1.21.11')

// The rig's registry holds only light values, which is too little for Movements.
const planMoves = (env) => loadBotFunctions(['knownMoves'], { ...env, PLAN_KNOWN: new Map() })
  .knownMoves(new Movements(Object.create(env.bot, { registry: { value: FULL_REGISTRY } })))

// The walk into reach moves the body to walkTo.
function withHands (env, walkTo = null) {
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => ({ ...base(p), getProperties: () => ({ lit: false }) })
  Object.assign(env.bot, {
    heldItem: null,
    inventory: { items: () => [] },
    pathfinder: { startCell: (p) => p.floored(), goto: async () => { if (walkTo) env.bot.entity.position = walkTo } },
    lookAt: async () => {},
    waitForTicks: async () => {},
    activateBlock: async () => {},
    activateItem () {},
    deactivateItem () {},
    isABed: (b) => b.name.endsWith('_bed')
  })
  env.bot.pathfinder.movements = planMoves(env)
  return Object.assign(env, { require, round: (v) => ({ x: v.x, y: v.y, z: v.z }), goals, CLICK_REACH: botConstant('CLICK_REACH') })
}

const UNSEEN = /not in my sight, blocked or unlit/

async function digat (env, at) {
  const acts = []
  withHands(env)
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => ({ ...base(p), digTime: () => 750 })
  env.bot.pathfinder.goto = async () => { acts.push('walk') }
  Object.assign(env.bot, { equip: async () => { acts.push('equip') }, dig: async () => { acts.push('dig') }, digTime: () => 750 })
  Object.assign(env, { bunker: { building: false }, reflexes: [], guardState: { hand: null }, digLock: botConstant('digLock'), stopPath () {}, setTimeout, clearTimeout, PICK_TIER: botConstant('PICK_TIER'), DIG_TOOL: botConstant('DIG_TOOL') })
  env.goals = { GoalNear: class { isEnd () { return false } } }
  const { handle, res } = routeHandler('/digat', env)
  await handle({ query: at }, res)
  return { body: res.body, error: res.error, acts }
}

async function activate (env, at) {
  const { handle, res } = routeHandler('/activate', env)
  await handle({ query: at }, res)
  return { body: res.body && JSON.parse(JSON.stringify(res.body)), error: res.error }
}

test('digat digs a block in lit sight, never one seen before and dark now, around a corner or in the dark', async () => {
  const coal = { x: '-1', y: '65', z: '0' }
  const lit = await digat(cave(LIT), coal)
  assert.strictEqual(lit.body.dug, 'coal_ore', 'control: in sight')
  assert.deepStrictEqual(lit.acts, ['dig'])
  const remembered = cave(DARK, FAR_END)
  remembered.SEEN.add(ck(-1, 65, 0))
  for (const [env, at, acts] of [[cave(LIT), { x: '9', y: '66', z: '0' }, []], [cave(DARK, FAR_END), coal, []], [remembered, coal, ['walk']]]) {
    const r = await digat(env, at)
    assert.match(r.error.message, UNSEEN)
    assert.doesNotMatch(r.error.message, /iron|coal|ore/)
    assert.strictEqual(r.body, undefined)
    assert.deepStrictEqual(r.acts, acts, 'no equip or dig, a walk only toward a remembered cell')
  }
})

test('activate presses a block in lit sight and gives its state only when the block is in lit sight after the walk', async () => {
  const coal = { x: '-1', y: '65', z: '0' }
  assert.deepStrictEqual((await activate(withHands(cave(LIT)), coal)).body, { activated: 'coal_ore', at: { x: -1, y: 65, z: 0 }, properties: { lit: false } }, 'control: in sight')
  assert.match((await activate(withHands(cave(DARK, FAR_END)), coal)).error.message, UNSEEN)
  const round = withHands(cave(LIT, FAR_END))
  round.walkToClick = async () => { round.bot.entity.position = new Vec3(8.5, 64, 0.5) }
  const away = await activate(round, coal)
  assert.deepStrictEqual(away.body, { activated: 'coal_ore', at: { x: -1, y: 65, z: 0 } }, 'out of lit sight after the walk')
})

const PLAYER_KEYS = require('minecraft-data')('1.21.11').entitiesByName.player.metadataKeys

function player (username, position, asleep) {
  const metadata = []
  metadata[PLAYER_KEYS.indexOf('sleeping_pos')] = asleep ? position.floored() : null
  return { id: username, type: 'player', name: 'player', username, position, metadata }
}

// A bed facing south has its head at z 1, inside the corridor's wall.
function bedRoom (foot, facing, players = [], { legacy = false, walkTo = null } = {}) {
  const [dx, dz] = { east: [1, 0], south: [0, 1] }[facing]
  const bed = (part) => ({ name: 'red_bed', boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.5625, 1]], transparent: true, light: 0, getProperties: () => ({ facing, occupied: false, part }) })
  const room = world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 9 && (y === 64 || y === 65), light: () => LIT })
  const env = withCells(withHands(room, walkTo), { [ck(...foot)]: bed('foot'), [ck(foot[0] + dx, foot[1], foot[2] + dz)]: bed('head') })
  env.bot.entities = Object.fromEntries(players.map((p) => [p.id, p]))
  env.shared.mcData.entitiesByName = { player: { metadataKeys: PLAYER_KEYS } }
  return Object.assign(env, { LEGACY_1710: legacy, staleEntities: new Set(), HANGS: botConstant('HANGS') })
}

async function activateBed (env, at) {
  const acts = []
  const walk = env.bot.pathfinder.goto
  env.bot.pathfinder.goto = async (g) => {
    if (!g.isEnd(env.bot.entity.position.floored())) acts.push('walk')
    await walk(g)
  }
  env.bot.lookAt = async () => { acts.push('look') }
  env.bot.activateBlock = async (b) => { acts.push(`click ${b.name}`) }
  return { ...(await activate(env, at)), acts }
}

const BED_FOOT = { x: '2', y: '64', z: '0' }
const BED_HEAD = { x: '3', y: '64', z: '0' }
// Asleep in the head cell 3,64,0 of the bed facing east from 2,64,0.
const SLEEPER = () => player('Steve', new Vec3(3.875, 64.9375, 0.5), true)

test('activate refuses a bed a seen player sleeps in, naming the sleeper, without a walk, look or click', async () => {
  const free = await activateBed(bedRoom([2, 64, 0], 'east'), BED_FOOT)
  assert.strictEqual(free.body?.activated, 'red_bed', `control: a free bed, ${free.error?.message}`)
  assert.deepStrictEqual(free.acts, ['look', 'click red_bed'])
  for (const at of [BED_FOOT, BED_HEAD]) {
    const taken = await activateBed(bedRoom([2, 64, 0], 'east', [SLEEPER()]), at)
    assert.strictEqual(taken.error?.message, 'Steve is sleeping in the red_bed at 3,64,0', at.x)
    assert.strictEqual(taken.body, undefined, at.x)
    assert.deepStrictEqual(taken.acts, [], at.x)
  }
})

test('activate clicks a bed whose sleeper lies hidden in a wall, or whose head cell holds an awake player', async () => {
  // A slab-floored pit at x 0 that puts the eye at y 64.12, under the bed's top at 64.5625.
  const hidden = withCells(bedRoom([3, 64, 0], 'south', [player('Steve', new Vec3(3.5, 64.9375, 1.875), true)]), {
    '0,63,0': { name: 'air', boundingBox: 'empty', shapes: [], light: LIT },
    '0,62,0': { name: 'stone_slab', boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.5, 1]], light: 0 }
  })
  hidden.bot.entity.position = new Vec3(0.5, 62.5, 0.5)
  const { seesLit } = loadBotFunctions(['seesLit'], { ...hidden })
  assert.deepStrictEqual([seesLit(new Vec3(3, 64, 0), 20), seesLit(new Vec3(3, 64, 1), 20)], [true, false], 'control: the foot seen, the head unseen')
  const walled = await activateBed(hidden, { x: '3', y: '64', z: '0' })
  assert.strictEqual(walled.body?.activated, 'red_bed', walled.error?.message)
  assert.deepStrictEqual(walled.acts, ['look', 'click red_bed'])
  const awake = await activateBed(bedRoom([2, 64, 0], 'east', [player('Steve', new Vec3(3.5, 64.5625, 0.5), false)]), BED_FOOT)
  assert.strictEqual(awake.body?.activated, 'red_bed', awake.error?.message)
  assert.deepStrictEqual(awake.acts, ['look', 'click red_bed'])
})

test('activate refuses a bed a player lies down in during the walk into reach, without a look or click', async () => {
  const env = bedRoom([6, 64, 0], 'east', [], { walkTo: new Vec3(4.5, 64, 0.5) })
  const walk = env.bot.pathfinder.goto
  env.bot.pathfinder.goto = async (g) => {
    await walk(g)
    env.bot.entities.Steve = player('Steve', new Vec3(7.875, 64.9375, 0.5), true)
  }
  const r = await activateBed(env, { x: '6', y: '64', z: '0' })
  assert.strictEqual(r.error?.message, 'Steve is sleeping in the red_bed at 7,64,0')
  assert.deepStrictEqual(r.acts, ['walk'])
})

test('activate and blockat show a bed without occupied on 1.7.10 and with it on 1.21', async () => {
  const blockat = (env) => {
    const { handle, res } = routeHandler('/blockat', env)
    handle({ query: BED_FOOT }, res)
    return res.body?.properties
  }
  for (const [legacy, properties] of [[false, { facing: 'east', occupied: false, part: 'foot' }], [true, { facing: 'east', part: 'foot' }]]) {
    assert.deepStrictEqual((await activateBed(bedRoom([2, 64, 0], 'east', [], { legacy }), BED_FOOT)).body?.properties, properties, `activate, legacy ${legacy}`)
    assert.deepStrictEqual(blockat(bedRoom([2, 64, 0], 'east', [], { legacy })), properties, `blockat, legacy ${legacy}`)
  }
})

test('blockat answers the cells the body fills and touches in the dark, never a cell five away or diagonal', () => {
  const blockat = (env, [x, y, z]) => {
    const { handle, res } = routeHandler('/blockat', env)
    handle({ query: { x: String(x), y: String(y), z: String(z) } }, res)
    return { body: res.body && JSON.parse(JSON.stringify(res.body)), error: res.error }
  }
  // Coal beside the feet, iron in the floor five ahead, diamond diagonal and open only to a pocket east of it.
  const passage = (light, cells = {}) => withHands(withCells(world({
    open: (x, y, z) => (x === 0 && z >= -6 && z <= 0 && (y === 64 || y === 65)) || (x === 2 && y === 64 && z === 1),
    ores: { '1,64,0': 'coal_ore', '0,63,-5': 'iron_ore', '1,64,1': 'diamond_ore' },
    light: () => light
  }), cells))
  const DOOR = { name: 'oak_door', boundingBox: 'block', light: 0 }
  const doorway = (light) => passage(light, { '0,64,0': DOOR, '0,65,0': DOOR })
  for (const cell of [[0, 63, 0], [0, 64, 0], [0, 66, 0], [1, 64, 0], [1, 65, 0]]) {
    const r = blockat(doorway(DARK), cell)
    assert.strictEqual(r.error, undefined, `${cell}: ${r.error && r.error.message}`)
    assert.deepStrictEqual(r.body.at, { x: cell[0], y: cell[1], z: cell[2] })
  }
  assert.strictEqual(blockat(doorway(DARK), [0, 64, 0]).body.name, 'oak_door', 'the door the feet stand in')
  assert.strictEqual(blockat(doorway(DARK), [1, 64, 0]).body.name, 'coal_ore', 'the wall beside the feet')
  assert.strictEqual(blockat(passage(LIT), [0, 63, -5]).body.name, 'iron_ore', 'control: five away in the light')
  for (const cell of [[0, 63, -5], [1, 64, 1]]) {
    const r = blockat(passage(DARK), cell)
    assert.match(r.error.message, UNSEEN, String(cell))
    assert.strictEqual(r.body, undefined, String(cell))
    assert.doesNotMatch(r.error.message, /iron|diamond|ore/, String(cell))
  }
})

// A corridor at z 0 from x 0 to 9 at light level light, with name in its south wall at 6,64,1, 5.6 blocks from the eye.
const wallCell = (name, light) => withHands(world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 9 && (y === 64 || y === 65), ores: { '6,64,1': name }, light: () => light }))

test('blockat and digat refuse a dark wall cell past 4 blocks alike whatever it holds, and never name it', async () => {
  const at = { x: '6', y: '64', z: '1' }
  const blockat = async (env) => {
    const { handle, res } = routeHandler('/blockat', env)
    await handle({ query: at }, res)
    return { body: res.body, error: res.error && res.error.message }
  }
  const digat = async (env) => {
    const acts = []
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => ({ ...base(p), digTime: () => 750 })
    env.bot.pathfinder.goto = async () => { acts.push('walk') }
    Object.assign(env.bot, { equip: async () => { acts.push('equip') }, dig: async () => { acts.push('dig') }, digTime: () => 750 })
    Object.assign(env, { bunker: { building: false }, reflexes: [], guardState: { hand: null }, digLock: botConstant('digLock'), stopPath () {}, setTimeout, clearTimeout, PICK_TIER: botConstant('PICK_TIER'), DIG_TOOL: botConstant('DIG_TOOL') })
    const { handle, res } = routeHandler('/digat', env)
    await handle({ query: at }, res)
    return { body: res.body, error: res.error && res.error.message, acts }
  }
  assert.strictEqual((await blockat(wallCell('diamond_ore', LIT))).body.name, 'diamond_ore', 'control: in lit sight')
  for (const route of [blockat, digat]) {
    const stone = await route(wallCell('stone', DARK))
    assert.match(stone.error, UNSEEN)
    assert.doesNotMatch(JSON.stringify(stone), /stone|diamond|ore|"(walk|equip|dig)"/)
    assert.deepStrictEqual(await route(wallCell('diamond_ore', DARK)), stone)
  }
})

test('making out shapes, a goto precheck and a plan in the dark leave the seen cells and the sight verdicts as passages does', () => {
  const dark = () => world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 9 && (y === 64 || y === 65), light: () => DARK })
  const verdicts = (env) => {
    const { cellKnown } = loadBotFunctions(['cellKnown'], { ...env })
    return [[3, 64, 0], [3, 65, 0], [3, 63, 0], [3, 64, 1], [3, 66, 0]].map(([x, y, z]) => cellKnown(new Vec3(x, y, z)))
  }
  const control = dark()
  runRoute('/passages', { radius: '8' }, control)
  const env = dark()
  const fns = loadBotFunctions(['shapeNear', 'airPrecheck', 'knownMoves'], { ...env, PLAN_KNOWN: new Map() })
  const m = fns.knownMoves({ getBlock: (pos, dx, dy, dz) => env.bot.blockAt(new Vec3(pos.x + dx, pos.y + dy, pos.z + dz)), getNeighbors: () => [] })
  let shapes = 0
  for (let x = -1; x <= 6; x++) for (let y = 62; y <= 67; y++) for (let z = -2; z <= 2; z++) {
    if (fns.shapeNear(new Vec3(x, y, z))) shapes++
    m.getBlock(new Vec3(x, y, z), 0, 0, 0)
  }
  assert.ok(shapes > 0, 'control: shapes made out')
  fns.airPrecheck(new Vec3(3, 64, 0), 0)
  runRoute('/passages', { radius: '8' }, env)
  assert.deepStrictEqual([...env.SEEN].sort(), [...control.SEEN].sort())
  assert.deepStrictEqual(verdicts(env), verdicts(dark()))
})

test('the eye makes out a shape in the dark 16 blocks out, not 17', () => {
  const env = world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 30 && (y === 64 || y === 65), light: () => DARK })
  env.bot.entity.position = new Vec3(1, 64, 0.5)
  const { shapeNear } = loadBotFunctions(['shapeNear'], env)
  assert.strictEqual(shapeNear(new Vec3(17, 65, 0)), 'air')
  assert.strictEqual(shapeNear(new Vec3(18, 65, 0)), null)
})

// env with the blocks at the 'x,y,z' keys of cells in place of its own.
function withCells (env, cells) {
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => {
    const c = cells[ck(p.x, p.y, p.z)]
    return c ? { position: new Vec3(p.x, p.y, p.z), skyLight: 0, type: 0, getProperties: () => ({}), ...c } : base(p)
  }
  return env
}


test('the lava watch fires on lava in sight, never on lava sealed in rock or behind a wall', () => {
  const watch = (cells) => {
    const env = withCells(cave(LIT), cells)
    const r = reflexIn('lava_watch', env)
    return r.check(env.bot) ? [r._hit.dir, r._hit.d] : null
  }
  assert.deepStrictEqual(watch({ '2,64,0': LAVA }), ['E', 2], 'control: lava in the room')
  assert.strictEqual(watch({ '2,64,-2': LAVA }), null, 'sealed in rock')
  assert.strictEqual(watch(behindWall(LAVA)), null, 'behind the wall')
})

// The lava watch over cells with the body at x 2 of the lit room: its event and the goal it walks to, or null when it stays quiet.
async function lavaWatch (cells) {
  const events = []
  let goal = null
  const env = {
    ...withCells(cave(LIT, 2), cells),
    bunker: { building: false },
    takeLegs () {},
    stopPath () {},
    emitEvent: (kind, msg) => events.push(msg),
    goals: { GoalNear: class { constructor (x, y, z, range) { Object.assign(this, { x, y, z, range }) } } }
  }
  env.bot.pathfinder = { setGoal: (g) => { goal = g } }
  const r = reflexIn('lava_watch', env)
  if (!r.check(env.bot)) return null
  await r.act(env.bot)
  return { event: events[0], goal }
}

test('the lava watch backs away from the nearest lava in sight', async () => {
  const { event, goal } = await lavaWatch({ '0,64,0': LAVA, '3,64,0': LAVA })
  assert.match(event, /^LAVA E ~1 /)
  assert.strictEqual(goal.x, 2.5 - 3, 'three blocks west, away from the lava 1 east')
})

test('the lava watch names lava in the body column as above, below or here', async () => {
  for (const [cell, dir] of [['2,64,0', 'here'], ['2,65,0', 'here'], ['2,63,0', 'below'], ['2,66,0', 'above']]) {
    const { event } = await lavaWatch({ [cell]: LAVA })
    assert.match(event, new RegExp(`^LAVA ${dir} ~0 `), cell)
  }
})

test('the ore callout names ore straight above or below the body as above or below', () => {
  const callout = (cell) => {
    const events = []
    const env = {
      ...world({ open: (x, y, z) => z === 0 && x >= 0 && x <= 3 && (y === 64 || y === 65), ores: { [cell]: 'coal_ore' }, light: () => LIT }),
      ORE_IDS: [1],
      ORE_ANNOUNCED: new Map(),
      sameVein,
      emitEvent: (kind, msg) => events.push(msg)
    }
    loadBotFunctions(['oreCallout'], env).oreCallout()
    return events
  }
  assert.match(callout('0,66,0')[0], /^coal_ore in view above ~\d+ \(y66\)$/)
  assert.match(callout('0,63,0')[0], /^coal_ore in view below ~\d+ \(y63\)$/)
})

test('the current watch fires on a current in lit sight or around the body, never on one behind a wall or in the dark', () => {
  const watch = (light, cells) => {
    const env = withCells(cave(light), cells)
    const r = reflexIn('current_watch', env)
    return r.check(env.bot) ? [r._dir, r._dist] : null
  }
  assert.deepStrictEqual(watch(LIT, { '2,64,0': current(LIT) }), ['E', 2], 'control: in lit sight')
  assert.strictEqual(watch(LIT, behindWall(current(LIT))), null, 'behind the wall')
  assert.strictEqual(watch(DARK, { '3,64,0': current(DARK) }), null, 'in the dark')
  assert.deepStrictEqual(watch(DARK, { '0,64,0': current(DARK) }), ['here', 0], 'around the feet in the dark')
  assert.deepStrictEqual(watch(LIT, { '0,63,0': current(LIT) }), ['below', 0], 'under the feet')
})

test('the current watch never takes a filled water cauldron for a current', () => {
  const fires = (block) => {
    const env = withCells(cave(LIT), { '1,64,0': block })
    return reflexIn('current_watch', env).check(env.bot)
  }
  assert.strictEqual(fires(current(LIT)), true, 'control: a current')
  assert.strictEqual(fires({ name: 'water_cauldron', boundingBox: 'block', light: LIT, metadata: 2 }), false)
})

test('the trek scans ahead along the way the body moves', async () => {
  const env = cave(LIT)
  let yaw = null
  Object.assign(env, {
    raySweep: (opts) => { yaw = opts.yaw; return { hits: [] } },
    terrainClass: () => 'stone',
    compass: () => 'N',
    emitEvent () {}
  })
  const trek = reflexIn('trek', env)
  trek._lastPos = env.bot.entity.position.offset(0, 0, 30)
  await trek.act(env.bot)
  const ahead = loadBotFunctions(['lookVec'], env).lookVec(yaw, 0)
  assert.ok(ahead.z < -0.99, `moving north the scan looks north, got ${ahead}`)
})

// A one-cell shaft up to y roof - 1, then stone to y sky - 1 and open air from y sky.
function shaft (light, roof = 66, sky = 70) {
  return world({ open: (x, y, z) => (x === 0 && z === 0 && y >= 64 && y < roof) || y >= sky, light: () => light })
}

test('overhead cover counts and tops the rock only once the sky shows, and gives no height past unseen rock', () => {
  const cover = (env) => {
    const { overheadCover, skyPhrase } = loadBotFunctions(['overheadCover', 'skyPhrase'], env)
    const oh = overheadCover()
    return [JSON.parse(JSON.stringify(oh)), skyPhrase(oh)]
  }
  const seenToSky = shaft(LIT)
  for (let y = 66; y <= 320; y++) seenToSky.SEEN.add(ck(0, y, 0))
  assert.deepStrictEqual(cover(seenToSky)[0], { sky: false, canopy: false, firstUp: 1, cover: 4, topY: 69 }, 'control: the column seen to the sky')
  const [oh, phrase] = cover(shaft(LIT))
  assert.deepStrictEqual(oh, { sky: false, canopy: false, firstUp: 1 })
  assert.doesNotMatch(phrase, /cover|top|~y|69|70/)
  assert.deepStrictEqual(cover(shaft(DARK, 71, 74)), [{ sky: false, unseen: true }, 'Overhead unseen. '], 'rock 5.4 blocks over the eye')
  const open = world({ open: (x, y, z) => x === 0 && z === 0 && y >= 64, light: () => LIT, skyLight: () => 15 })
  assert.deepStrictEqual(cover(open)[0], { sky: true }, 'sky light 15 at the head')
})

test('overhead cover tells canopy from rock by the solids in sight, and remembered cover with none in sight is neither', () => {
  // The column seen to the sky in light, with first in the three cells from `up` over the head and behind in the cell above.
  const column = (first, behind, { up = 2, light = LIT } = {}) => {
    const lo = 65 + up, hi = lo + 3
    const env = world({ open: (x, y, z) => y >= 64 && !(x === 0 && z === 0 && y >= lo && y <= hi), light: () => light })
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (p.x === 0 && p.z === 0 && p.y >= lo && p.y <= hi ? { ...base(p), name: p.y === hi ? behind : first } : base(p))
    for (let y = 66; y <= 320; y++) env.SEEN.add(ck(0, y, 0))
    return env
  }
  const cover = (env) => {
    const { overheadCover, skyPhrase } = loadBotFunctions(['overheadCover', 'skyPhrase'], env)
    return skyPhrase(overheadCover())
  }
  const map = (env) => runRoute('/map', { radius: '2' }, { ...env, require, SURFACE: new Map(), indoors: () => false })
  assert.strictEqual(cover(column('oak_leaves', 'oak_leaves')), 'Under tree canopy (leaves 2 up). ', 'control: the leaves in sight')
  assert.strictEqual(cover(column('oak_leaves', 'stone')), cover(column('oak_leaves', 'oak_leaves')))
  assert.strictEqual(map(column('stone', 'stone', { up: 11 })).underground, true, 'control: rock in sight')
  // Leaves 11 up at midnight, past the reach of the dark.
  const night = column('spruce_leaves', 'spruce_leaves', { up: 11, light: DARK })
  assert.strictEqual(cover(night), 'Cover overhead (first solid 11 up), not in sight now. ')
  const slice = map(night)
  assert.deepStrictEqual([slice.underground, slice.note], [null, 'this map is a SLICE at your depth, NOT the surface: Cover overhead (first solid 11 up), not in sight now.'])
})

test('overhead cover scans no cell above the top of the world', () => {
  const env = shaft(LIT)
  env.bot.game = { minY: 0, height: 256 }
  for (let y = 66; y <= 400; y++) env.SEEN.add(ck(0, y, 0))
  let highest = -Infinity
  const blockAt = env.bot.blockAt
  env.bot.blockAt = (p) => { highest = Math.max(highest, p.y); return blockAt(p) }
  const oh = loadBotFunctions(['overheadCover'], env).overheadCover()
  assert.deepStrictEqual(JSON.parse(JSON.stringify(oh)), { sky: false, canopy: false, firstUp: 1, cover: 4, topY: 69 })
  assert.ok(highest <= 255, `scanned up to y${highest}`)
})

test('the walked trail marks only what the body fills and sees by its light, never a cell behind a wall', () => {
  const trail = (light) => {
    const env = withCells(cave(light), behindWall(AIR))
    env.markSeen = (x, y, z) => env.SEEN.add(ck(x, y, z))
    loadBotFunctions(['markTrail'], env).markTrail(new Vec3(0, 64, 0))
    return env.SEEN
  }
  const lit = trail(LIT)
  assert.ok(lit.has('3,64,0') && lit.has('2,63,0'), 'control: the room and its floor in sight')
  assert.ok(!lit.has('2,64,-2') && !lit.has('1,64,-2'), 'the pocket behind the wall')
  const dark = trail(DARK)
  assert.ok(dark.has('0,64,0') && dark.has('0,65,0') && dark.has('3,64,0') && dark.has('2,63,0'), 'the body and the room within four blocks')
  // From the north-west corner of its cell, the eye is 4.5 blocks from the floor corner 3,63,3.
  const room = world({ open: (x, y, z) => Math.abs(x) <= 4 && Math.abs(z) <= 4 && (y === 64 || y === 65), light: () => DARK })
  room.bot.entity.position = new Vec3(0.05, 64, 0.05)
  room.markSeen = (x, y, z) => room.SEEN.add(ck(x, y, z))
  loadBotFunctions(['markTrail'], room).markTrail(new Vec3(0, 64, 0))
  assert.ok(room.SEEN.has('3,63,0') && room.SEEN.has('-3,63,-3'), 'control: the floor within four blocks')
  assert.ok(!room.SEEN.has('3,63,3'), 'past four blocks')
})

// The gaze reply of a body looking north from 0,64,0 over env, and the cells it marked seen.
function gaze (env) {
  env.bot.entity.pitch = 0
  Object.assign(env, { markSeen: (x, y, z) => env.SEEN.add(ck(x, y, z)), DARK_RAY: botConstant('DARK_RAY') })
  return { reply: runRoute('/gaze', {}, env), seen: env.SEEN }
}

// The 'x,y,z' keys whose cell lies more than d blocks from the eye of a body at 0,64,0.
const fartherThan = (keys, d) => [...keys].filter((k) => {
  const [x, y, z] = k.split(',').map(Number)
  const gap = (v, lo) => Math.max(lo - v, 0, v - lo - 1)
  return Math.hypot(gap(0.5, x), gap(65.62, y), gap(0.5, z)) > d
})

const cavern = (light) => world({ open: (x, y, z) => Math.abs(x) <= 6 && Math.abs(z) <= 6 && y >= 64 && y <= 70, light: () => light })

test('gaze in total darkness names only the floor within four blocks, and says it is too dark past it', () => {
  const lit = gaze(cavern(LIT))
  assert.match(lit.reply.summary, /stone/, 'control: lit')
  const dark = gaze(cavern(DARK))
  assert.deepStrictEqual([dark.reply.surfaces.map((s) => s.name), dark.reply.openings], [['stone'], []])
  assert.ok(dark.reply.surfaces[0].nearest <= 4, `the floor ${dark.reply.surfaces[0].nearest} out`)
  assert.deepStrictEqual(fartherThan(dark.seen, 4), [], 'no cell past the four blocks light 0 shows')
  assert.doesNotMatch(dark.reply.summary, /coal|open space/)
  assert.match(dark.reply.summary, /too dark to see/)
})

test('gaze at the edge of the loaded world in the dark says too dark, not open space', () => {
  const edge = (light) => {
    const env = world({ open: () => true, light: () => light })
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (p.z < -6 ? null : base(p))
    return gaze(env).reply.summary
  }
  assert.match(edge(LIT), /open space/, 'control: lit')
  const dark = edge(DARK)
  assert.doesNotMatch(dark, /open space/)
  assert.match(dark, /too dark to see/)
})

test('a line through the seam where two blocks meet at an edge sees nothing behind it', () => {
  // Lit open ground with stone at 1,y,0 and 0,y,1 for y 64..66, the body at 0,64,0.
  const env = world({ open: (x, y, z) => y >= 64 && !(y <= 66 && x + z === 1 && x * z === 0), light: () => LIT })
  Object.assign(env, { markSeen: (x, y, z) => env.SEEN.add(ck(x, y, z)), DARK_RAY: botConstant('DARK_RAY') })
  const { castRay, lookVec, entityPerceptible } = loadBotFunctions(['castRay', 'lookVec', 'entityPerceptible'], env)
  const behind = () => [...env.SEEN].filter((k) => { const [x, , z] = k.split(',').map(Number); return x >= 1 && z >= 1 })
  assert.strictEqual(castRay(lookVec(Math.PI / 4, 0), 24), null, 'control: open ground to the north-west')
  assert.ok(env.SEEN.has('-2,65,-2'), 'control: the ground it crossed')
  assert.strictEqual(castRay(lookVec(-3 * Math.PI / 4, 0), 24).name, 'stone')
  assert.deepStrictEqual(behind(), [])
  const zombie = (x, z) => entityPerceptible({ type: 'mob', name: 'zombie', position: new Vec3(x, 64, z), metadata: [0] }, { cells: new Set() })
  assert.strictEqual(zombie(-2.5, -2.5), true, 'control: a zombie to the north-west')
  assert.strictEqual(zombie(3.5, 3.5), false)
})

const snowLayer = (layers) => ({ name: 'snow', boundingBox: 'empty', shapes: [], light: LIT, getProperties: () => ({ layers }) })
function rayOver (cells, open = (x, y) => y >= 64) {
  const env = withCells(world({ open, light: () => LIT }), cells)
  Object.assign(env, { markSeen: (x, y, z) => env.SEEN.add(ck(x, y, z)), DARK_RAY: botConstant('DARK_RAY') })
  return { env, ...loadBotFunctions(['castRay', 'lookVec'], env) }
}

test('a look down at ore under a snow layer names the snow, never the ore', () => {
  for (const layers of [1, 8]) {
    const { env, castRay } = rayOver({ '2,63,0': { name: 'coal_ore', type: IDS.coal_ore, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], light: 0 }, '2,64,0': snowLayer(layers) })
    // From the eye at 0.5,65.62,0.5 to the ore's centre.
    const hit = castRay(new Vec3(2, -2.12, 0).unit(), 24)
    assert.deepStrictEqual([hit?.name, hit?.pos.toArray()], ['snow', [2, 64, 0]], `${layers} layers`)
    assert.strictEqual(env.SEEN.has('2,63,0'), false, `${layers} layers, the ore`)
  }
})

test('a level look over a snow layer names the block behind it', () => {
  const stone = { name: 'stone', type: IDS.stone, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], light: 0 }
  // The level look from the eye at 65.62 passes over the snow's top at 65.125.
  const { castRay, lookVec } = rayOver({ '2,64,0': stone, '2,65,0': snowLayer(1) }, (x, y) => y >= 64 && x < 5)
  const hit = castRay(lookVec(-Math.PI / 2, 0), 24)
  assert.deepStrictEqual([hit?.name, hit?.pos.toArray()], ['stone', [5, 65, 0]])
})

test('a look that strikes a snow layer reports the distance to the layer, not to its cell', () => {
  const down = rayOver({ '0,64,0': snowLayer(1) }).castRay(new Vec3(0, -1, 0), 24)
  assert.deepStrictEqual([down?.name, down?.pos.toArray(), down?.dist], ['snow', [0, 64, 0], 1.5], 'straight down from a body in the snow')
  // From the eye at 0.5,65.62,0.5 to the layer's top at 2.5,64.125,0.5.
  const slant = rayOver({ '2,64,0': snowLayer(1) }).castRay(new Vec3(2, -1.495, 0).unit(), 24)
  assert.deepStrictEqual([slant?.name, slant?.pos.toArray(), slant?.dist], ['snow', [2, 64, 0], 2.5], 'slanted')
})

const LADDER = { name: 'ladder', boundingBox: 'block', light: LIT }
const doorAt = (open) => ({ name: 'oak_door', boundingBox: 'block', light: LIT, getProperties: () => ({ open }) })

test('a block shows through an open door or a ladder, never through a closed door', () => {
  const through = (cell) => findsCoal(withCells(tunnel(4, LIT), { '2,64,0': cell, '2,65,0': cell }))
  assert.strictEqual(through(doorAt(true)), true, 'open door')
  assert.strictEqual(through(LADDER), true, 'ladder')
  assert.strictEqual(findsCoal(withCells(tunnel(4, LIT), { '0,64,0': LADDER, '0,65,0': LADDER })), true, 'a ladder the body stands on')
  assert.strictEqual(through(doorAt(false)), false)
})

test('blockat reads a lit rung in the middle of a ladder shaft from below, from above and through the rungs at an angle', () => {
  // A lit room at y 62..63 under a ladder shaft at 0,64..70,0 open at y 71..72, diamond behind its wall at 2,67,0, a ladder buried at 3,66,0.
  const ladderShaft = (x, y) => {
    const rungs = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [ck(0, 64 + i, 0), LADDER]))
    const env = withHands(withCells(world({
      open: (cx, cy, cz) => (cy >= 62 && cy <= 63 && Math.abs(cx) <= 2 && Math.abs(cz) <= 2) || (cx === 0 && cz === 0 && (cy === 71 || cy === 72)),
      ores: { '2,67,0': 'diamond_ore' },
      light: () => LIT
    }), { ...rungs, '3,66,0': LADDER }))
    env.bot.entity.position = new Vec3(x, y, 0.5)
    return env
  }
  const blockat = (env, [x, y, z]) => {
    const { handle, res } = routeHandler('/blockat', env)
    handle({ query: { x: String(x), y: String(y), z: String(z) } }, res)
    return { name: res.body && res.body.name, error: res.error && res.error.message }
  }
  const below = () => ladderShaft(0.5, 62)
  const above = () => ladderShaft(0.5, 71)
  assert.deepStrictEqual(blockat(below(), [0, 64, 0]), { name: 'ladder', error: undefined }, 'control: the bottom rung over the room')
  assert.deepStrictEqual(blockat(below(), [0, 67, 0]), { name: 'ladder', error: undefined }, 'the middle rung from below')
  assert.deepStrictEqual(blockat(above(), [0, 67, 0]), { name: 'ladder', error: undefined }, 'the middle rung from above')
  // Only lines to the bottom face, through the rung below, miss the rock at 1,64,0.
  assert.deepStrictEqual(blockat(ladderShaft(1.2, 62), [0, 65, 0]), { name: 'ladder', error: undefined }, 'the second rung from the room at an angle')
  for (const [env, cell, what] of [[below(), [2, 67, 0], 'diamond behind the shaft wall'], [above(), [2, 67, 0], 'diamond behind the shaft wall from above'], [below(), [3, 66, 0], 'the buried ladder']]) {
    const r = blockat(env, cell)
    assert.match(r.error || '', UNSEEN, what)
    assert.strictEqual(r.name, undefined, what)
  }
})

test('a lit floor indoors shows through a closed fence gate or a fence, never through a wall', () => {
  // A lit corridor under rock along z 0, blocked at x 3, with the floor cell 6,63,0 beyond.
  const through = (cell) => {
    const env = withCells(world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 8, light: () => LIT }), { '3,64,0': cell, '3,65,0': cell })
    return loadBotFunctions(['knownCell'], env).knownCell(new Vec3(6, 63, 0))
  }
  const post = (name) => ({ name, boundingBox: 'block', light: LIT, getProperties: () => ({ open: false }) })
  assert.strictEqual(through(AIR), true, 'control: nothing in the way')
  assert.strictEqual(through(post('oak_fence_gate')), true, 'closed fence gate')
  assert.strictEqual(through(post('oak_fence')), true, 'fence')
  assert.strictEqual(through(post('cobblestone_wall')), false)
})

const LEAF = { name: 'oak_leaves', boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], transparent: true, type: 9, light: 0, skyLight: 15 }
const TRUNK = new Vec3(4, 65, 0)
// Noon open ground with an oak log at eye height at 4,65,0, a log above, below beneath, leaves on its sides and at x,65,0 per x in west.
function treeLog (below, west = []) {
  const log = { name: 'oak_log', type: IDS.oak_log, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], light: 0 }
  const leaves = Object.fromEntries(['3,65,0', '5,65,0', '4,65,1', '4,65,-1', ...west.map((x) => `${x},65,0`)].map((k) => [k, LEAF]))
  return withCells(world({ open: (x, y) => y >= 64, ores: { '4,65,0': 'oak_log' }, light: () => 0, skyLight: () => 15 }), {
    ...leaves,
    '4,66,0': log,
    ...(below === 'oak_log' && { '4,64,0': log })
  })
}
const logSeen = (env) => {
  const { seesLit, nearestVisible } = loadBotFunctions(['seesLit', 'nearestVisible'], env)
  const nearest = nearestVisible([IDS.oak_log], 16)
  return { seesLit: seesLit(TRUNK, 64), nearest: nearest && [nearest.position.x, nearest.position.y, nearest.position.z] }
}

test('a log in a tree shows through the leaves around it in the sun', () => {
  for (const below of ['oak_log', 'air']) assert.deepStrictEqual(logSeen(treeLog(below)), { seesLit: true, nearest: [4, 65, 0] }, `${below} below`)
})

test('a log in a tree shows behind two leaves on every line from the eye, never behind three', () => {
  assert.deepStrictEqual(logSeen(treeLog('oak_log', [2])), { seesLit: true, nearest: [4, 65, 0] }, 'two leaves')
  assert.deepStrictEqual(logSeen(treeLog('oak_log', [1, 2])), { seesLit: false, nearest: null }, 'three leaves')
})

test('a melee or torch line stops at a leaf', () => {
  const env = treeLog('oak_log')
  const { lineCell } = loadBotFunctions(['lineCell'], env)
  const eye = env.bot.entity.position.offset(0, 1.62, 0)
  assert.ok(lineCell(eye, new Vec3(3, 65.5, 0.5), new Vec3(3, 65, 0), true), 'control: up to the leaf')
  assert.strictEqual(lineCell(eye, new Vec3(4, 65.5, 0.5), TRUNK, true), null)
})

const TRUNK_QUERY = { x: '4', y: '65', z: '0' }
// The tree without the leaf between the body and the log.
const bareTrunk = () => withCells(treeLog('oak_log'), { '3,65,0': AIR })

test('digat refuses a log seen only through a leaf, naming the leaf, and digs it with the leaf gone', async () => {
  const leafy = await digat(treeLog('oak_log'), TRUNK_QUERY)
  assert.strictEqual(leafy.error?.message, 'oak_leaves at 3,65,0 is in the way')
  assert.deepStrictEqual(leafy.acts, [], 'no equip or dig')
  const bare = await digat(bareTrunk(), TRUNK_QUERY)
  assert.strictEqual(bare.body?.dug, 'oak_log', bare.error?.message)
  assert.deepStrictEqual(bare.acts, ['dig'])
})

test('activate refuses a log seen only through a leaf without clicking, and clicks it with the leaf gone', async () => {
  const run = async (env) => {
    const clicks = []
    withHands(env)
    env.bot.activateBlock = async (b) => { clicks.push(b.name) }
    env.walkToClick = async () => {}
    return { ...(await activate(env, TRUNK_QUERY)), clicks }
  }
  const leafy = await run(treeLog('oak_log'))
  assert.strictEqual(leafy.error?.message, 'oak_leaves at 3,65,0 is in the way')
  assert.deepStrictEqual(leafy.clicks, [])
  const bare = await run(bareTrunk())
  assert.strictEqual(bare.body?.activated, 'oak_log', bare.error?.message)
  assert.deepStrictEqual(bare.clicks, ['oak_log'])
})

test('an unloaded cell between the body and a block hides the block', () => {
  const env = tunnel(5, LIT)
  assert.strictEqual(findsCoal(env), true, 'control: every cell loaded')
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => (p.x === 2 ? null : base(p))
  assert.strictEqual(findsCoal(env), false)
})

// A lit room at x 0..3, z 0 and a pocket at x 0..2, z -2 that one cell of stone seals off from it.
const besidePocket = (ores = {}) => world({ open: (x, y, z) => (y === 64 || y === 65) && ((z === 0 && x >= 0 && x <= 3) || (z === -2 && x >= 0 && x <= 2)), ores, light: () => LIT })

// The narrator's lines and pulse reply after a zombie at cell x, 64, z joins env, a skeleton already at known when given.
function pulseWithZombie (env, x, z, known = null) {
  const lines = []
  Object.assign(env.bot, { entities: {}, health: 20, food: 20 })
  Object.assign(env, {
    reflexes: [],
    staleEntities: new Set(),
    HOSTILE_NAMES: botConstant('HOSTILE_NAMES'),
    pulseLog: [],
    streams: { pulseSeq: 0 },
    console: { log: (line) => lines.push(line) }
  })
  loadBotFunctions(['airFlood', 'knownCell'], env)
  env.reflexes.push(combatReflexIn(env))
  const narrator = reflexIn('narrator', env)
  if (known) env.bot.entities[2] = { id: 2, type: 'hostile', name: 'skeleton', position: new Vec3(known[0] + 0.5, 64, known[1] + 0.5), metadata: [0] }
  assert.strictEqual(narrator.check(env.bot), false, 'control: the first pulse seeds the baseline')
  env.bot.entities[1] = { id: 1, type: 'hostile', name: 'zombie', position: new Vec3(x + 0.5, 64, z + 0.5), metadata: [0] }
  if (narrator.check(env.bot)) narrator.act()
  return [...lines, JSON.stringify(runRoute('/pulse', {}, env))].join('\n')
}

test('the narrator and pulse name a hostile in shared air, never one sealed behind rock', () => {
  assert.match(pulseWithZombie(besidePocket(), 3, 0), /hostile zombie E ~3/, 'control: in the room')
  assert.doesNotMatch(pulseWithZombie(besidePocket(), 1, -2), /zombie/)
})

test('the narrator names the hostile that just appeared, not a nearer one already in view', () => {
  assert.match(pulseWithZombie(besidePocket(), 3, 0, [1, 0]), /hostile zombie E ~3/)
})

// The world events after the cells at [x, y, z] in env turn from the from block (dirt) to the to block (farmland).
function tilled (env, cells, from = block('dirt', 3, 'block'), to = block('farmland', 3, 'block')) {
  const events = []
  Object.assign(env, { recentOwnEdits: new Map(), changeBuf: [], lastChangeEmit: 0, ambientChange, emitEvent: (kind, msg) => events.push(msg) })
  const { noteWorldChange, worldChangeEvent } = loadBotFunctions(['noteWorldChange', 'worldChangeEvent'], env)
  for (const p of cells) noteWorldChange(from(p), to(p))
  worldChangeEvent()
  return events
}

test('a block change in a sealed room beside the bot raises no world event, the same change in sight does', () => {
  const room = [2, 63, 0]
  const pocket = [1, 63, -2]
  assert.deepStrictEqual(tilled(besidePocket(), [room]), ['changed near me: dirt→farmland E ~2'], 'control: the room floor')
  assert.deepStrictEqual(tilled(besidePocket(), [pocket]), [])
  assert.deepStrictEqual(tilled(besidePocket(), [room, pocket]), ['changed near me: dirt→farmland E ~2'], 'both at once')
  assert.match(tilled(besidePocket(), [[2, 64, 1]], stoneAt, airAt).join(), /stone→air/, 'control: the room wall broken in sight')
  const seenEarlier = besidePocket()
  seenEarlier.SEEN.add(ck(1, 64, -3))
  assert.deepStrictEqual(tilled(seenEarlier, [[1, 64, -3]], stoneAt, airAt), [], 'a wall seen earlier and out of sight now')
})

test('a chest seen and then broken out of sight stays listed until the bot sees its cell again', () => {
  const ores = { '2,64,-2': 'chest' }
  const env = besidePocket(ores)
  Object.assign(env, {
    require,
    SEEN_CAP: 1000,
    seenEdits: 0,
    SURFACE: new Map(),
    SURFACE_CAP: 1000,
    surfaceEdits: 0,
    ...stationMemory(),
    resolveBlockIds: (name) => (name === 'chest' ? [IDS.chest] : [])
  })
  const inRoom = env.bot.entity.position
  const inPocket = new Vec3(0.5, 64, -1.5)
  const { markTrail, knownChests, targetChest } = loadBotFunctions(['markTrail', 'knownChests', 'targetChest'], env)
  const listed = () => knownChests(12).map((c) => ck(c.pos.x, c.pos.y, c.pos.z))
  const at = { x: '2', y: '64', z: '-2' }
  env.bot.entity.position = inPocket
  markTrail(inPocket.floored())
  env.bot.entity.position = inRoom
  assert.deepStrictEqual(listed(), ['2,64,-2'], 'control: the chest stands')
  delete ores['2,64,-2']
  assert.deepStrictEqual(listed(), ['2,64,-2'])
  assert.deepStrictEqual(targetChest(at).cb.position, new Vec3(2, 64, -2))
  env.bot.entity.position = inPocket
  assert.deepStrictEqual(listed(), [])
  assert.throws(() => targetChest(at), { message: 'no chest at 2,64,-2 (air)' })
})

test('digat at a cell seen before and out of sight now walks there before it says the cell is air', async () => {
  // A lit room at x 0..3, z 0 and a lit pocket at x 0..6, z -2 that one cell of stone seals off from it.
  const pocket = () => world({ open: (x, y, z) => (y === 64 || y === 65) && ((z === 0 && x >= 0 && x <= 3) || (z === -2 && x >= 0 && x <= 6)), light: () => LIT })
  const digat = async (arrive) => {
    const env = pocket()
    env.SEEN.add(ck(6, 64, -2))
    const acts = []
    env.bot.pathfinder = { startCell: (p) => p.floored(), goto: async () => { acts.push('walk'); if (arrive) env.bot.entity.position = new Vec3(4.5, 64, -1.5) }, movements: planMoves(env) }
    Object.assign(env, { bunker: { building: false }, reflexes: [], guardState: { hand: null }, digLock: botConstant('digLock'), stopPath () {}, require, round: (v) => ({ x: v.x, y: v.y, z: v.z }), goals })
    const { handle, res } = routeHandler('/digat', env)
    await handle({ query: { x: '6', y: '64', z: '-2' } }, res)
    return { body: res.body, error: res.error, acts }
  }
  const there = await digat(true)
  assert.deepStrictEqual(JSON.parse(JSON.stringify([there.body, there.acts])), [{ already: 'air', at: { x: 6, y: 64, z: -2 } }, ['walk']])
  const short = await digat(false)
  assert.match(short.error.message, UNSEEN)
  assert.deepStrictEqual([short.body, short.acts], [undefined, ['walk']])
})

// env with the senses besides the lay of the land and the sky stubbed, and nobody else online.
function sensesStubbed (env) {
  Object.assign(env.bot, { health: 20, food: 20, username: 'Bot', experience: { level: 0 } })
  return {
    ...env,
    require,
    round: (v) => v,
    shared: { ...env.shared, ready: true },
    sceneEntities: () => ({ threats: [], groups: {} }),
    resolveBlockIds: () => [],
    veinScan: () => null,
    waterState: () => null,
    hearSummary: () => null,
    doorsInSight: () => [],
    stepView: () => null,
    indoors: () => false,
    heldInfo: () => null,
    jobs: { list: () => [] },
    chatLog: { cursor: 0 },
    waypoints: { list: () => ({}) },
    reflexes: [{ name: 'combat', fairFill: () => ({ cells: new Set() }) }],
    onlineNames: () => [],
    flatText
  }
}

// The verbose scene reply as JSON and the boot summary over env.
function summaries (env) {
  const stubbed = sensesStubbed(env)
  return [JSON.stringify(runRoute('/scene', { verbose: '1' }, stubbed)), runRoute('/boot', {}, stubbed).summary]
}

// The boot reply over env with names online.
const bootOf = (env, names) => runRoute('/boot', {}, { ...sensesStubbed(env), onlineNames: () => names })

// A lit room at x -3..3, z -3..3 on a stone floor over a lava lake at y 34, with a one-wide hole at x 2, z 0
// from the floor down to y bottom.
function roomOverLava (bottom) {
  const open = (x, y, z) => ((y === 64 || y === 65) && Math.abs(x) <= 3 && Math.abs(z) <= 3) ||
    (x === 2 && z === 0 && y >= bottom && y <= 63) || (y === 34 && Math.abs(x) <= 6 && Math.abs(z) <= 6)
  const env = world({ open, light: () => LIT })
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => (p.y === 34 && open(p.x, p.y, p.z) ? { ...LAVA, position: new Vec3(p.x, p.y, p.z), skyLight: 0 } : base(p))
  return env
}

test('scene and boot name no lava and no depth down a shaft the bot cannot see into', () => {
  const [scene, boot] = summaries(roomOverLava(35))
  for (const s of [scene, boot]) assert.doesNotMatch(s, /LAVA|lava|~30/)
  assert.deepStrictEqual(summaries(roomOverLava(63)), [scene, boot], 'the shaft and the lake read unlike a hole one deep')
})

test('scene and boot report a drop on open ground the bot can see, with the lava at its foot', () => {
  // A plateau to x 2 above a lava pool at y 55 on a floor at y 54, all under open sky.
  const env = world({ open: (x, y) => y >= (x <= 2 ? 64 : 55), light: () => LIT, skyLight: () => 15 })
  env.bot.registry = REGISTRY
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => (p.x >= 3 && p.y === 55 ? { ...LAVA, type: 8, position: new Vec3(p.x, p.y, p.z), skyLight: 14 } : base(p))
  for (const s of summaries(env)) assert.match(s, /falls away E at 3, floor ~9 down \(LAVA below\)/)
})

test('scene and boot give the depth of a ravine open to the sky, and no lava on a floor the bot cannot see', () => {
  // A ravine at x 3..4 open to the sky down to y 54 with lava on its floor, the bot 2 blocks back from its edge.
  const ravine = (x) => x === 3 || x === 4
  const env = world({ open: (x, y) => y >= (ravine(x) ? 54 : 64), light: () => LIT, skyLight: () => 15 })
  env.bot.registry = REGISTRY
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => (ravine(p.x) && p.y === 54 ? { ...LAVA, type: 8, position: new Vec3(p.x, p.y, p.z), skyLight: 14 } : base(p))
  for (const s of summaries(env)) {
    assert.match(s, /falls away E at 3, floor ~10 down/)
    assert.doesNotMatch(s, /LAVA|lava/)
  }
})

test('the lay of the land in a remembered cave takes water as a floor only while the bot sees it', () => {
  // A corridor at x -3..2, z 0 ending in a pit at x 2 down to y 55, its water from y 58 down, the cells down to y 58
  // seen once. The body stands at the lip, its eye over the pit.
  const around = (light) => {
    const pit = (x, z) => x === 2 && z === 0
    const env = world({ open: (x, y, z) => z === 0 && ((y === 64 || y === 65) && x >= -3 && x <= 2 || pit(x, z) && y >= 55), light: () => light })
    env.bot.entity.position = new Vec3(1.95, 64, 0.5)
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (pit(p.x, p.z) && p.y >= 55 && p.y <= 58 ? { name: 'water', type: 9, boundingBox: 'empty', shapes: [], light, skyLight: 0, metadata: 0, getProperties: () => ({ level: '0' }), position: new Vec3(p.x, p.y, p.z) } : base(p))
    for (let x = -4; x <= 3; x++) for (let y = 58; y <= 66; y++) for (let z = -1; z <= 1; z++) env.SEEN.add(ck(x, y, z))
    return loadBotFunctions(['spatial3D'], env).spatial3D()
  }
  assert.match(around(LIT), /falls away E at 1, floor ~6 down \(water below\)/, 'control: the water in sight')
  assert.match(around(DARK), /falls away E at 1, floor out of sight;/)
})

test('the lay of the land names lava at feet level in sight by its own glow, never behind a wall', () => {
  // A dark corridor at x -3..6, z 0 with lava at x 5 filling the feet cell, all of it seen once, walled across at x 3 with wall.
  const around = (wall) => {
    const env = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= -3 && x <= 6 && !(wall && x === 3), light: () => DARK })
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (p.x === 5 && p.y === 64 && p.z === 0 ? { ...LAVA, shapes: [], light: DARK, skyLight: 0, position: new Vec3(p.x, p.y, p.z) } : base(p))
    for (let x = -4; x <= 7; x++) for (let y = 62; y <= 66; y++) for (let z = -1; z <= 1; z++) env.SEEN.add(ck(x, y, z))
    return loadBotFunctions(['spatial3D'], env).spatial3D()
  }
  assert.match(around(false), /LAVA E 5/)
  assert.doesNotMatch(around(true), /LAVA|lava/)
})

test('map draws a floor changed out of sight as last seen, and the new block once in sight', () => {
  let light = LIT
  const planked = new Set()
  // A room at x -5..5, z -5..5 with its ceiling above the map's top, on a stone floor at y 63.
  const env = world({ open: (x, y, z) => Math.abs(x) <= 5 && Math.abs(z) <= 5 && y >= 64 && y <= 70, light: () => light })
  const base = env.bot.blockAt
  env.bot.blockAt = (p) => (planked.has(ck(p.x, p.y, p.z)) ? { ...base(p), name: 'oak_planks', type: 9 } : base(p))
  env.bot.registry = { blocks: { 0: { name: 'air', emitLight: 0 }, 3: { name: 'stone', emitLight: 0 }, 9: { name: 'oak_planks', emitLight: 0 } } }
  Object.assign(env, { require, SEEN_CAP: 1000, seenEdits: 0, SURFACE: new Map(), SURFACE_CAP: 1000, surfaceEdits: 0, ...stationMemory(), indoors: () => false })
  const { markTrail, markSeen } = loadBotFunctions(['markTrail', 'markSeen'], env)
  markTrail(new Vec3(0, 64, 0))
  // The floor at 5,63,0 lies past the trail's box.
  markSeen(5, 63, 0)
  // The glyph of column x 5, z 0.
  const glyph = () => runRoute('/map', { radius: '5' }, env).grid.split('\n')[5][10]
  assert.strictEqual(glyph(), '#', 'control: the stone floor in sight')
  light = DARK
  planked.add('5,63,0')
  assert.strictEqual(glyph(), '#')
  light = LIT
  assert.strictEqual(glyph(), '=')
})

function snowyGround (snow) {
  const full = { boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], light: 0 }
  const cells = { '1,63,0': { ...full, name: 'coal_ore', type: IDS.coal_ore }, '-1,63,0': { ...full, name: 'grass_block', type: IDS.stone } }
  if (snow) for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (x || z) cells[ck(x, 64, z)] = { ...snowLayer(1), skyLight: 15 }
  return withCells(world({ open: (x, y) => y >= 64, light: () => LIT, skyLight: () => 15 }), cells)
}

test('map draws snowy ground as snow, whatever lies under the snow', () => {
  const grid = (snow) => runRoute('/map', { radius: '2' }, { ...snowyGround(snow), require, SURFACE: new Map(), indoors: () => false }).grid
  assert.strictEqual(grid(false), '#####\n#####\n#.@ #\n#####\n#####', 'control: bare ground')
  assert.strictEqual(grid(true), '.....\n.....\n..@..\n.....\n.....')
})

test('map draws a snow layer seen once and out of sight now from memory', () => {
  // Row 5, column 10 of the grid is the column at x 5, z 0.
  const glyph = (seen) => {
    const env = world({ open: (x, y, z) => Math.abs(x) <= 5 && Math.abs(z) <= 5 && y >= 64 && y <= 70, light: () => DARK })
    const base = env.bot.blockAt
    env.bot.blockAt = (p) => (p.x === 5 && p.y === 64 && p.z === 0 ? { ...snowLayer(1), type: 20, position: new Vec3(5, 64, 0), skyLight: 0, light: DARK } : base(p))
    env.bot.registry = { blocks: { 0: { name: 'air', emitLight: 0 }, 3: { name: 'stone', emitLight: 0 }, 20: { name: 'snow', emitLight: 0 } } }
    Object.assign(env, { require, SEEN_CAP: 1000, seenEdits: 0, SURFACE: new Map(), SURFACE_CAP: 1000, surfaceEdits: 0, ...stationMemory(), indoors: () => false })
    if (seen) loadBotFunctions(['markSeen'], env).markSeen(5, 64, 0)
    return runRoute('/map', { radius: '5' }, env).grid.split('\n')[5][10]
  }
  assert.strictEqual(glyph(false), '·', 'control: never seen')
  assert.strictEqual(glyph(true), '.')
})

function snowyCorridor (seen) {
  const snow = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [ck(i + 1, 64, 0), snowLayer(1)]))
  const env = withCells(world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= -2 && x <= 8, light: () => LIT }), snow)
  return runRoute('/section', { dir: 'e' }, { ...env, sectionColumns, floorPhrase, seenNow: (p) => seen(p.x, p.y), seesShape: () => false })
}

test('section reads the floor under a known snow layer as level, and still draws that floor unseen', () => {
  const under = (x, y) => y === 63 && x >= 1 && x <= 8
  const unknown = snowyCorridor((x, y) => !under(x, y) && !(y === 64 && x >= 1 && x <= 8))
  assert.strictEqual(unknown.summary, 'Section E from (0,64,0): floor: level d0, floor unknown at d1–8; headroom 1–2; sealed from d9.', 'control: the snow unknown too')
  const known = snowyCorridor((x, y) => !under(x, y))
  assert.strictEqual(known.summary, 'Section E from (0,64,0): floor: level d0–8; headroom 2; sealed from d9.')
  // Columns d 1..8 along y 63.
  assert.strictEqual(known.grid.split('\n').find((r) => r.startsWith('y 63')).slice(5).slice(3, 11), '????????')
})

function snowyExit (cellKnown, shape = () => false, knownCell = cellKnown) {
  const env = world({ open: (x, y, z) => x >= 0 && x <= 8 && (z === 0 || z === 1) && (y === 64 || y === 65 || (x === 8 && y === 63 && z === 0)), light: () => LIT })
  const on = (f) => (p) => f(p.x, p.y, p.z)
  return runRoute('/passages', { radius: '8' }, { ...withCells(env, { '8,64,1': snowLayer(1) }), cellKnown: on(cellKnown), knownCell: on(knownCell), seesShape: on(shape) }).exits.E
}

test('passages walks to a known snow layer over an unseen floor before a cell over a drop', () => {
  const floorUnknown = (x, y) => x === 8 && y === 63
  const snowCell = (x, y, z) => x === 8 && y === 64 && z === 1
  const shapeOnly = snowyExit((x, y, z) => !floorUnknown(x, y) && !snowCell(x, y, z), snowCell)
  assert.deepStrictEqual([shapeOnly.cells, shapeOnly.sample], [4, { x: 8, y: 64, z: 0 }], 'control: the snow made out by its shape only')
  assert.deepStrictEqual(snowyExit((x, y) => !floorUnknown(x, y)).sample, { x: 8, y: 64, z: 1 })
})

test('passages prefers no floor under a snow layer that cellKnown lacks, though knownCell has it', () => {
  const floorUnknown = (x, y) => x === 8 && y === 63
  const snowCell = (x, y, z) => x === 8 && y === 64 && z === 1
  const exit = snowyExit((x, y, z) => !floorUnknown(x, y) && !snowCell(x, y, z), snowCell, (x, y) => !floorUnknown(x, y))
  assert.deepStrictEqual([exit.cells, exit.sample], [4, { x: 8, y: 64, z: 0 }])
})

// An open column above the body at 0,64,0 holding sky light sky.
const shaftToSky = (sky, timeOfDay = NOON) => world({ open: (x, y, z) => x === 0 && z === 0 && y >= 64, light: () => LIT, skyLight: () => sky, timeOfDay })
// A lit shaft up from the body at 0,64,0, capped by rock at y 80.
const underRock = () => world({ open: (x, y, z) => x === 0 && z === 0 && y >= 64 && y < 80, light: () => LIT })

// The state reply over env, the senses besides sight and the sky stubbed.
function stateOf (env) {
  Object.assign(env.bot.entity, { pitch: 0, onGround: true })
  Object.assign(env.bot, { health: 20, food: 20, experience: { level: 0 }, oxygenLevel: 20, game: { dimension: 'overworld', ...env.bot.game }, registry: REGISTRY, blockAtCursor: () => null })
  return runRoute('/state', {}, { ...env, waterState: () => null, heldInfo: () => null, round: (v) => v, shared: { ...env.shared, ready: true } })
}

test('state and scene tell the time only while the sky shows', () => {
  const told = (env) => {
    const state = stateOf(env)
    const [scene] = summaries(env)
    return [state.timeOfDay, /"time"|day|t=6000/.test(scene)]
  }
  assert.deepStrictEqual(told(shaftToSky(15)), [NOON, true], 'control: under open sky')
  assert.deepStrictEqual(told(underRock()), [undefined, false])
})

test('the scene alert for a buried body names the running self-rescue or the give-up it left here, else says to dig out', () => {
  const alert = (rescue, stuck = null) => {
    const digLock = botConstant('digLock')
    if (rescue) claimRescue(digLock)
    const env = { ...sensesStubbed(underRock()), digLock, RESCUE_NAME: botConstant('RESCUE_NAME'), stuck, lastFeet: null, waterState: () => ({ buried: true }) }
    return runRoute('/scene', { verbose: '1' }, env).summary.match(/^[^.]*\. /)[0]
  }
  const advice = (text) => text.slice(text.indexOf('; ') + 2)
  assert.strictEqual(alert(false), "⚠ BURIED — head in a solid block's reach, SUFFOCATING; dig out NOW. ")
  assert.strictEqual(advice(alert(true)), 'the buried self-rescue is freeing it. ')
  const why = 'the head block bedrock cannot be dug'
  assert.strictEqual(advice(alert(false, { why, feet: new Vec3(0, 64, 0), out: null })), `the buried self-rescue gave up: ${why}. `)
  assert.strictEqual(advice(alert(false, { why, feet: new Vec3(1, 64, 0), out: null })), 'dig out NOW. ', 'a give-up in another feet cell')
})

// The time of day and last sight of the sky in the state reply, and the time words of the scene summary.
function timeTold (env) {
  const state = stateOf(env)
  const summary = JSON.parse(summaries(env)[0]).summary
  return { timeOfDay: state.timeOfDay, lastSky: state.lastSky, scene: summary.match(/(?:day|dusk|night|dawn) \(t=\d+\)\. |(?:Last saw sky|Probably) [^.]*\. /)?.[0] ?? null }
}

const sawSky = (env, at, timeOfDay, cycle = true) => Object.assign(env.SKY_SEEN, { at, timeOfDay, age: env.bot.time.age, cycle })

test('state and scene estimate the phase from the last sight of the sky, never from the time of day the server sends since', () => {
  const clock = { now: 1000000 }
  const env = shaftToSky(15)
  env.Date = { now: () => clock.now }
  assert.deepStrictEqual(timeTold(env), { timeOfDay: NOON, lastSky: undefined, scene: 'day (t=6000). ' }, 'control: under open sky')
  env.bot.blockAt = underRock().bot.blockAt
  env.bot.time.timeOfDay = MIDNIGHT
  // The next physics tick.
  env.SKY_IN_SIGHT.clear()
  clock.now += 1000
  assert.deepStrictEqual(timeTold(env), { timeOfDay: undefined, lastSky: 'probably day now, last saw sky just now', scene: 'Probably day now, last saw sky just now. ' })
  clock.now += 10 * 60000
  assert.deepStrictEqual(timeTold(env), { timeOfDay: undefined, lastSky: 'probably day now, last saw sky ~10 min ago', scene: 'Probably day now, last saw sky ~10 min ago. ' })
})

test('underground the estimate moves on with the server ticks since the last sight of the sky and crosses into night', () => {
  const clock = { now: 1000000 }
  const env = underRock()
  env.Date = { now: () => clock.now }
  sawSky(env, clock.now, NOON)
  const after = (ticks) => {
    env.bot.time.age = env.SKY_SEEN.age + ticks
    clock.now = env.SKY_SEEN.at + ticks * 50
    return timeTold(env)
  }
  assert.deepStrictEqual(after(7000), { timeOfDay: undefined, lastSky: 'probably dusk now, last saw sky ~5 min ago', scene: 'Probably dusk now, last saw sky ~5 min ago. ' })
  const night = after(9000)
  assert.deepStrictEqual(night, { timeOfDay: undefined, lastSky: 'probably night now, last saw sky ~5 min ago', scene: 'Probably night now, last saw sky ~5 min ago. ' })
  assert.doesNotMatch(JSON.stringify([stateOf(env), summaries(env)]), /15000|t=/, 'no tick of the estimate')
  assert.strictEqual(after(20000).lastSky, 'probably day now, last saw sky ~15 min ago', 'past midnight into the next day')
})

test('with the day cycle off at the last sight of the sky, state names the phase then, also once the cycle runs again', () => {
  const clock = { now: 1000000 }
  const env = underRock()
  env.Date = { now: () => clock.now }
  sawSky(env, clock.now, NOON, false)
  env.bot.time.age += 9000
  clock.now += 9000 * 50
  assert.deepStrictEqual(timeTold(env), { timeOfDay: undefined, lastSky: 'last saw sky ~5 min ago, day then', scene: 'Last saw sky ~5 min ago, day then. ' })
  env.bot.time.doDaylightCycle = true
  assert.strictEqual(stateOf(env).lastSky, 'last saw sky ~5 min ago, day then')
})

test('in another dimension the estimate names the overworld', () => {
  const env = underRock()
  sawSky(env, Date.now(), NOON)
  env.bot.time.age += 9000
  env.bot.game.dimension = 'the_nether'
  assert.strictEqual(stateOf(env).lastSky, 'probably night in the overworld now, last saw sky just now')
})

test('a night slept through underground restarts the estimate at the first time of day after waking', () => {
  const env = underRock()
  env.bot = Object.assign(new EventEmitter(), env.bot)
  sawSky(env, Date.now(), MIDNIGHT)
  loadBotFunctions(['wireSkyInSightRefresh'], env).wireSkyInSightRefresh()
  env.bot.emit('wake')
  assert.strictEqual(stateOf(env).lastSky, 'probably night now, last saw sky just now', 'control: before the time arrives')
  // The server skips the night without the age moving on.
  Object.assign(env.bot.time, { timeOfDay: 0, age: env.bot.time.age + 20 })
  env.bot.emit('time')
  assert.strictEqual(stateOf(env).lastSky, 'probably day now, last saw sky just now')
})

test('a clock read underground restarts the estimate at its time of day', () => {
  const env = underRock()
  sawSky(env, Date.now(), NOON)
  env.bot.time.timeOfDay = MIDNIGHT
  assert.strictEqual(stateOf(env).lastSky, 'probably day now, last saw sky just now', 'control: no clock read')
  env.bot.heldItem = { name: 'clock', count: 1 }
  assert.strictEqual(stateOf(env).timeOfDay, MIDNIGHT)
  env.bot.heldItem = null
  assert.strictEqual(stateOf(env).lastSky, 'probably night now, last saw sky just now')
})

test('the last sight of the sky is just now for 5 minutes, then ~5 min ago', () => {
  const clock = { now: 1000000 }
  const env = underRock()
  env.Date = { now: () => clock.now }
  sawSky(env, clock.now, NOON)
  const lastSky = (min) => {
    clock.now = 1000000 + min * 60000
    return stateOf(env).lastSky
  }
  assert.strictEqual(lastSky(3), 'probably day now, last saw sky just now')
  assert.strictEqual(lastSky(6), 'probably day now, last saw sky ~5 min ago')
})

test('state and scene say nothing of the time before the bot has seen the sky, also with the server ticks moving on', () => {
  const env = underRock()
  env.bot.time.age += 9000
  assert.doesNotMatch(JSON.stringify([stateOf(env), summaries(env)]), /lastSky|last saw|probably|t=/i)
})

test('a clock in hand tells the time underground in the overworld, never in the Nether', () => {
  const holding = (dimension, slot) => {
    const env = underRock()
    env.bot.game.dimension = dimension
    const clock = { name: 'clock', count: 1 }
    if (slot === 'offhand') env.bot.inventory.slots[45] = clock
    else env.bot.heldItem = clock
    return timeTold(env)
  }
  const shown = { timeOfDay: NOON, lastSky: undefined, scene: 'day (t=6000). ' }
  assert.deepStrictEqual(holding('overworld', 'main'), shown)
  assert.deepStrictEqual(holding('overworld', 'offhand'), shown, 'in the offhand')
  assert.deepStrictEqual(holding('the_nether', 'main'), { timeOfDay: undefined, lastSky: undefined, scene: null })
})

test('scene reads the feet by the light a torch just placed on the wall gives them, not the stale light of the chunk', () => {
  // The tunnel's chunk reports block light 0 everywhere, torch or not.
  const scene = (torch) => {
    const env = wireLight(tunnel(8, DARK))
    env.bot.world = { getBlockLight: (p) => env.bot.blockAt(p).light }
    if (torch) env.bot.emit('blockUpdate', stoneAt(torch), torchAt(torch))
    return JSON.parse(summaries(env)[0]).summary
  }
  assert.match(scene(null), /Dim \(light 0\)\. /, 'control: no torch')
  assert.doesNotMatch(scene([3, 65, 1]), /Dim/)
})

test('scene reads a lit room as lit while the body stands on soul sand', () => {
  const scene = (light) => {
    const room = world({ open: (x, y, z) => y >= 64 && y <= 66 && Math.abs(x) <= 3 && Math.abs(z) <= 3, light: () => light })
    const env = withCells(room, { '0,64,0': { name: 'soul_sand', boundingBox: 'block', shapes: [[0, 0, 0, 1, 0.875, 1]], light: 0 } })
    env.bot.entity.position = new Vec3(0.5, 64.875, 0.5)
    return JSON.parse(summaries(env)[0]).summary
  }
  assert.match(scene(DARK), /Dim \(light 0\)\. /, 'control: a dark room')
  assert.doesNotMatch(scene(LIT), /Dim/)
})

// A lit room at x -3..3, z -3..3, y 64..65.
const litRoom = (open = () => true, light = LIT) => world({ open: (x, y, z) => (y === 64 || y === 65) && Math.abs(x) <= 3 && Math.abs(z) <= 3 && open(x, y, z), light: () => light })

test('state names a block the body is stuck inside, and has no inside key while the body stands free', () => {
  const walled = litRoom()
  const plain = walled.bot.blockAt
  walled.bot.blockAt = (p) => {
    const b = plain(p)
    return ck(b.position.x, b.position.y, b.position.z) === '0,64,0' ? { ...b, name: 'cobblestone_wall', boundingBox: 'block', shapes: [[0.25, 0, 0.25, 0.75, 1.5, 0.75]] } : b
  }
  assert.deepStrictEqual(stateOf(walled).inside, { name: 'cobblestone_wall', x: 0, y: 64, z: 0 })
  assert.ok(!('inside' in stateOf(litRoom())))
})

test('state never names a block the body overlaps out of sight, also one seen before', () => {
  // A stone block at 1,64,1 the body at 0.8,64,0.8 overlaps by its corner.
  const post = () => {
    const env = litRoom((x, y, z) => !(x === 1 && y === 64 && z === 1))
    env.bot.entity.position = new Vec3(0.8, 64, 0.8)
    return env
  }
  assert.deepStrictEqual(stateOf(post()).inside, { name: 'stone', x: 1, y: 64, z: 1 }, 'control: in sight')
  const unseen = post()
  unseen.SEEN.add(ck(1, 64, 1))
  const reply = stateOf({ ...unseen, seesLit: () => false })
  assert.ok(!('inside' in reply))
  assert.doesNotMatch(JSON.stringify(reply), /stone/)
})

test('state keeps its keys in order, the time after inside', () => {
  const env = litRoom()
  const plain = env.bot.blockAt
  env.bot.blockAt = (p) => {
    const b = plain(p)
    return ck(b.position.x, b.position.y, b.position.z) === '0,64,0' ? { ...b, name: 'cobblestone_wall', boundingBox: 'block', shapes: [[0.25, 0, 0.25, 0.75, 1.5, 0.75]] } : b
  }
  Object.assign(env.SKY_SEEN, { at: Date.now(), timeOfDay: NOON })
  env.bot.game.gameMode = 'survival'
  assert.deepStrictEqual(Object.keys(stateOf(env)), ['pos', 'yaw', 'pitch', 'health', 'food', 'oxygen', 'xpLevel', 'onGround', 'dimension', 'gameMode', 'inside', 'lastSky', 'held', 'lookingAt'])
})

test('boot names the online players cleaned, each cut at 32 characters, at most 20 of them', () => {
  const env = shaftToSky(15)
  const wide = '\u{1D538}'.repeat(40)
  const few = bootOf(env, ['Probe', 'Al\u200bex\n', '\u2800', wide])
  assert.deepStrictEqual([few.online, few.onlineMore], [['Probe', 'Alex', '\u{1D538}'.repeat(32)], undefined])
  const many = bootOf(env, [' ', ...Array.from({ length: 23 }, (_, i) => `p${i}`)])
  assert.deepStrictEqual([many.online, many.onlineMore], [Array.from({ length: 20 }, (_, i) => `p${i}`), 3])
  assert.deepStrictEqual(bootOf(env, ['Owner', 'Owner\u200b']).online, ['Owner'], 'names equal after cleaning show once')
  assert.deepStrictEqual(bootOf(env, [wide, '\u{1D538}'.repeat(32) + '\u{1D539}'.repeat(8)]).online, ['\u{1D538}'.repeat(32)], 'names equal after the cut show once')
  const dupes = bootOf(env, [...Array.from({ length: 20 }, (_, i) => `p${i}`), 'p0\u200b', 'p1\u200b'])
  assert.deepStrictEqual([dupes.online.length, dupes.onlineMore], [20, undefined], 'duplicates after cleaning do not count in onlineMore')
  assert.deepStrictEqual(bootOf(env, []).online, [], 'nobody else online')
  assert.strictEqual(many.summary, bootOf(env, []).summary, 'the summary names no player')
})

test('boot tells the dimension, and the time only while the sky shows, as state does', () => {
  const clock = (env) => {
    const state = stateOf(env)
    const { dimension, timeOfDay, lastSky } = bootOf(env, [])
    assert.deepStrictEqual({ dimension, timeOfDay, lastSky }, { dimension: state.dimension, timeOfDay: state.timeOfDay, lastSky: state.lastSky }, 'boot and state agree')
    return { dimension, timeOfDay, lastSky }
  }
  assert.deepStrictEqual(clock(shaftToSky(15)), { dimension: 'overworld', timeOfDay: NOON, lastSky: undefined }, 'control: under open sky')
  assert.deepStrictEqual(clock(underRock()), { dimension: 'overworld', timeOfDay: undefined, lastSky: undefined })
  const seen = underRock()
  sawSky(seen, Date.now(), NOON)
  assert.deepStrictEqual(clock(seen), { dimension: 'overworld', timeOfDay: undefined, lastSky: 'probably day now, last saw sky just now' })
})

test('nightfall stays silent underground and fires once at the first sight of the sky', () => {
  const env = shaftToSky(0, MIDNIGHT)
  const events = []
  env.emitEvent = (kind) => events.push(kind)
  const { nightfall } = loadBotFunctions(['nightfall'], env)
  let fired = nightfall(false)
  assert.deepStrictEqual(events, [])
  const sky = shaftToSky(15, MIDNIGHT)
  env.bot.blockAt = sky.bot.blockAt
  // The next physics tick.
  env.SKY_IN_SIGHT.clear()
  fired = nightfall(fired)
  fired = nightfall(fired)
  assert.deepStrictEqual(events, ['nightfall'])
})

// Runs the one blockUpdate handler of bot.js that names marker on env.bot.
function wireBlockUpdate (env, marker, names) {
  env.bot = Object.assign(new EventEmitter(), env.bot)
  const src = wiredSource()
  const handlers = [...src.matchAll(/^bot\.on\('blockUpdate', \(oldB, newB\) => /gm)]
    .map((m) => m[0] + balanced(src, m.index + m[0].length) + ')')
    .filter((h) => h.includes(marker))
  assert.strictEqual(handlers.length, 1, `blockUpdate handlers of bot.js naming ${marker}`)
  const ctx = loadBotFunctions(names, env)
  vm.runInContext(handlers[0], ctx)
  return ctx
}

test('a cell a block change walls off reads unseen at once, not once its kept sight runs out', () => {
  let now = 1000
  const cells = {}
  const env = withCells(tunnel(4, LIT), cells)
  env.Date = { now: () => now }
  const { cellKnown } = wireBlockUpdate(env, 'SIGHT_MEMO', ['cellKnown'])
  const beyond = new Vec3(3, 64, 0)
  assert.strictEqual(cellKnown(beyond), true, 'control: in sight')
  cells['2,64,0'] = cells['2,65,0'] = { name: 'stone', boundingBox: 'block', light: 0 }
  now += 100
  assert.strictEqual(cellKnown(beyond), true, 'control: walled off with no block update')
  env.bot.emit('blockUpdate', airAt([2, 64, 0]), stoneAt([2, 64, 0]))
  assert.strictEqual(cellKnown(beyond), false)
})

test('a mob that a door just closed seals off leaves the entity list at once', () => {
  let now = 1000
  let open = true
  const door = { name: 'oak_door', boundingBox: 'block', light: LIT, getProperties: () => ({ open }) }
  const corridor = world({ open: (x, y, z) => z === 0 && (y === 64 || y === 65) && x >= 0 && x <= 8, light: () => LIT })
  const env = withCells(corridor, { '4,64,0': door, '4,65,0': door })
  env.bot.entities = { 1: { id: 1, type: 'hostile', name: 'zombie', position: new Vec3(6.5, 64, 0.5), metadata: [0] } }
  Object.assign(env, { Date: { now: () => now }, staleEntities: new Set(), round: (v) => v, reflexes: [] })
  wireBlockUpdate(env, '_fill', ['airFlood', 'knownCell', 'touchesFill'])
  env.reflexes.push(combatReflexIn(env))
  const listed = () => runRoute('/entities', {}, env).count
  assert.strictEqual(listed(), 1, 'control: the door open')
  open = false
  now += 100
  assert.strictEqual(listed(), 1, 'control: the door closed with no block update')
  const closed = block('oak_door', 3, 'block')([4, 64, 0])
  env.bot.emit('blockUpdate', closed, closed)
  assert.strictEqual(listed(), 0)
})
