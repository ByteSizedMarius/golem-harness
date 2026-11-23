# Changelog

Changes to the harness, newest first. Most entries exist because something went wrong in play,
and each says what happened and what the harness does now. A heading's date is the play session,
or the day of a release or removal, and the commit messages carry the detail.

## 2026-11-23: a block behind a slab is seen over it

A furnace set into a wall behind a slab counter answered `not in my sight, blocked or unlit` to
`smelt` and `furnace` from every stand, though its upper half shows over the slab. Block sight
treated a slab's whole cell as a wall. It now tests a sight line against the boxes of a partial
block (a slab, stairs, a carpet, a bed, a closed door), as the sight of mobs and drops already did,
so the line passes over a bottom slab and under a top one. A block under a floor of slabs stays
unseen, and so does a slab hidden behind another slab from an eye below their tops. Glass panes,
iron bars and a grave still stop the line in their whole cell, since a 1.7.10 client can draw them
wider than the boxes the bot holds. On a 1.7.10 server the cell of a slab or of stairs holds no
light of its own, so a face behind one shows by the light of the cells above and beside it, as that
client draws it. A melee swing and the look for a torch spot pass over a slab the same way.

## 2026-11-18: a gather or a mine skips a block it has no seen way to

A `gather` of dirt beside a trench walked to wall blocks it had no spot to dig them from. Each walk
searched for a path for the full 10 s before the block was skipped, so two such blocks took 20 s of a
30 s job. A `mine` walk to such a block ran the same search, and its timeout ended the whole call.
Before a gather walks to a block, and before a mine walks to one itself (a block with open sky above
it, something above it that would fall, or no shape), it now checks whether a spot to dig it from
connects to where the bot stands through ground the bot has seen. If none does, the block is skipped
for now and comes back once one of the digs lands or the bot stands somewhere else. A gather that
runs out of other blocks or trips its circuit breaker while such blocks wait adds how many it saw
with no seen way to them, and no longer says that none is ripe or natural. A mine that finds no
other block says the same, and a mine ends that way after 41 skips with no dig landing in between.

## 2026-11-18: a walk to a drop gives up on its first search that runs out of time

A walk to a drop it had no way to, on a roof or across a ravine, ran three path searches of 10 s
each, with a march toward the drop between the last two, before it answered `no-path`. A walk to a
drop now answers `no-path` at once when its first search runs out of time with no path at all. When
that search found a way or part of one, the bot walks it, and a search that runs out of time on that
walk ends it. Walks to coordinates, blocks, waypoints and players keep the march and the second try.

## 2026-11-18: a gather that sees nothing looks again from where it last saw something

A `gather` on a terraced field followed a drop into a pit beside a bed and stopped at 17 of 30 with
`no reachable wheat left`. From down there the bed's own edge hid every crop, and the search runs
from wherever the body stands. Before it stops on an empty search, `gather` now walks back to the
place its last search with a result ran from and searches once more.

## 2026-11-18: a drop in a closed pocket is given up without a search

A `gather` of dirt dug under a tree trunk, and its drops fell into a trench closed by the trunk
over the only way in. The walk to each drop searched for a path three times, 10 s each, and again
after every dig, so the job took 131 to 203 s for one or two dirt. Before a walk to a drop plans,
the harness now checks whether a body could get from the drop to where the bot stands without
digging. If none could, the walk answers `no-path` at once and the drop stays listed as
`unreached`. The same job takes 11 to 31 s.

## 2026-11-18: gather and mine keep track of their own drops while they fall

`gather` and `mine` counted a drop of their own dig as seen only within a block of the dug cell.
Wheat seeds that rolled down a terrace step were refused as unseen and left behind. A drop now
counts as seen from the dig until it has come to rest and moves again, as a player who watched it
fall knows where it went.

## 2026-11-17: gather and the scene's ore veins find blocks in sight behind buried ones

`gather` took the 40 matching blocks nearest the bot and only then kept the ones in sight, so a
block in plain view never came up behind 40 buried blocks, blocks it had given up on, blocks past
its climb or drop limits or blocks under water. The ore veins in `scene` missed ore in sight behind
512 buried ores the same way. Both now search the blocks in sight nearest first, as `mine` and
`find` do, and a `gather` whose search stops early with nothing to dig says so.

## 2026-11-16: walks keep off farmland and end in reach of the block they click

Only the `sow` job's walks kept off farmland, so a `goto` or a `gather` across a terraced field
could drop or jump onto a plot and trample it. No walk now plans a move that comes down hard on
farmland the bot has seen: a drop, a jump across a gap or a jump up out of water. Walking across a
field on its own level and stepping up onto it from dry ground still plan. A `goto` whose only way
comes down on farmland ends with reason `farmland` and names the first farmland block it would land
on, and `trample=1` walks it anyway. Fleeing a mob, taking cover and backing off from lava ignore
the rule.

A drop onto a path beside a field often came down on the field. The walk counted the drop's cell as
reached while the body was still falling toward it and steered on to the next cell, a plot on the
path's level, so the body touched down on the plot from a block up, in 7 of 12 such drops. Where
the cell after a drop is farmland on the same level, the walk now steers at the drop's cell until
the body has landed on it, and it does not sprint into the drop. This patches
mineflayer-pathfinder's walk executor. Carpet, snow or a waterlogged slab on the path can still let
the body come down on the farmland, a block placed into the landing cell while the body falls
stalls the walk for about 3.6 seconds, and a `follow` whose player turns back at the edge can step
down onto the path.

A 1.7.10 server collides farmland as a full block, where the bot's 1.21 data has it 15/16 high, so
the bot reported its feet 1/16 inside every plot it stood on. The `GOLEM_SERVER_OVERRIDES` file
takes a new `shapes` key that gives blocks their collision boxes as `[x1, y1, z1, x2, y2, z2]`
lists, and `"shapes": {"farmland": [[0, 0, 0, 1, 1, 1]]}` makes farmland a full block for walking,
standing and planning. A box outside its cell, or over 1.5 high, is refused when the file is read.
Torch support and opacity still go by the version's own boxes.

`/furnace` walked to within 2 blocks of a furnace, `/smelt` within 4, and `/grave`, `/enchant` and
`/rename` within 2 of their block, then clicked wherever the walk ended, even on a cell behind a
wall. A furnace two blocks above the floor had no cell within 2, and the walk searched for its full
10 seconds. These routes, `/activate`, `/use` other than sowing or pouring and `craft`'s walk to
its table now walk as the chest routes do: to a cell where the block is within a player's reach
and a face of it is in sight, judged on the block's own box, so a grave post or a pressure plate
behind a 1-high block counts only where it shows. A walk that ends anywhere else replies that the
block is out of reach or sight from where it ended, and where only leaves hide the block it names
the first leaf in the way. The walk to a bed ends close enough to the head for a 1.7.10 server to
let the body sleep.

Walking round the end of a wall, sliding along one or bumping into it moved the body into the block
at some coordinates, such as faces at x or z 2, 32 or 512. The server held the body there with
position corrections, it took suffocation damage, and the buried rescue took over and ended the
walk. After a collision prismarine-physics rebuilds the body's box from its stored position, and
rounding left that box a hair inside the face, where the collision no longer stopped it. A box that
close to a face now counts as touching it. This patches prismarine-physics' collision code.

A `sow` job ended at the first plot whose click never went out, such as one where a reflex took the
hand or the seed would not equip. It now tries that plot again a full click gap later, once the
hand is free, up to three times, then lists it in the new `refused` with the reason, and a run of
three such plots stops the job. A fight or a bunker build still ends it. The job counted the
columns it never saw as `unseen` without saying where they were, and `unseenAt` now lists them as
x,z runs such as `46..54,-39`. Ground below a step's edge or at the bottom of a narrow hole stays
unseen after a fully planted bed.

## 2026-11-14: a seed click reports what the server did, and `sow` plants a whole bed

The pilot planted a terraced field plot by plot and counted about 90 seeds sown while a fifth of
the field held wheat. `/use` with a seed replied ok whenever the cell above the farmland was out of
sight, planted or not. It now replies from the server's answer: the crop when the cell above is in
sight, otherwise the seed count dropping by one. A click the server ignored replies `ok: false`,
and so does one the server never answered. A seed is clicked only from where a player could aim at
the farmland's top, and a plot whose crop is in sight is refused.

One cause of ignored clicks was in the bot. A 1.7.10 server ignores block clicks after it corrects
a player's position until a move packet carries the corrected position exactly, and the bot's
move-packet throttle could replace that answer with the next tick's position. The answer to a
server position now goes out at once and unchanged.

`sow` is a new job for a rectangle of farmland. It plants every empty plot the bot has seen there,
the highest terrace first, and clicks each plot once. Its walks plan no drop or jump onto farmland
the bot can see, since a landing can trample the plot. The result counts the plots sown and
occupied, lists the ones the server ignored, the ones no walk reached and the ones that turned
into another block, and counts the columns the bot has not seen.

## 2026-11-09: the lava watch warns about every new lava, and digs pick up their drops

The bot died three times beside lava it had poured itself, with no warning. After one warning the
lava watch remembered where the bot stood and how far the lava was, and a later lava at the same
spot and distance muted it for 30 seconds. It now remembers the lava cells it has seen and warns
about every new one, or one that comes closer, and forgets them once no lava is in view.

`/mine` and `/gather` left drops lying where a player would have picked them up: in the 1-high
niche a dig leaves in a wall, or where a log dug from above fell. The walk to a drop now ends
wherever a player's pickup reach covers it, reached through open cells only, and steps to the edge
of that cell nearest the drop. A drop the walk misses is chased once more. A drop of the bot's own
dig counts as seen while it lies within a block of the dug cell, and a falling drop is judged once
it lands. A drop out of every player's reach, such as one on top of a pillar, stays where it is.

Smaller fixes: a walk that stalls while still planning says so, instead of naming the block in
front of the bot. The block search behind vein scans, `/gather`, door and station lookups no longer
misses a block a step or two away diagonally. `/enchant` names an item it had to drop because the
pockets were full. This patches mineflayer's block search and inventory plugin.

## 2026-11-08: renames, smelting and tosses report what the server did

`/rename`, `/smelt`, `/furnace` and `/toss` reported what the bot predicted, not what the server
did, so a rename the server refused, or one it charged a different number of levels for, read as
done. `/rename` now reports the levels the server took and fails when the item comes back
unrenamed. On a 1.7.10 server it refuses a rename the bot can't afford and a name over 30
characters before walking to the anvil. `/smelt` and `/furnace` report the counts the server
moved, and say so when it moved more than asked. `/toss` counts the items the server threw from
the drops that appear at the bot's hand. On a vanilla 1.7.10 enchanting table, `/enchant` no longer
clicks lapis that the table never takes. This patches mineflayer's anvil and inventory plugins.

## 2026-11-08: equipping one of two lookalike items holds the one asked for

Equipping one of two items of the same kind that differ only in their data (a silk touch and a
fortune pickaxe, a worn and a fresh sword) made the server swap them while the bot still saw the
old layout, until it reconnected. A silk touch dig could run with the fortune pickaxe and still
report success. The bot's click prediction now treats such items as different, and closing a
container repairs a slot that differs only in its data. `/equip` refuses an item the chosen armour
slot can't take. It wears one item of a stack (pumpkins, skulls) and returns the rest, and it says
when nothing went on. This patches prismarine-windows' click prediction and mineflayer's inventory
plugin.

## 2026-11-08: items taken from a chest with full pockets stay in the chest

Taking items out of a chest or grave with too little room in the pockets left the extra stack on
the cursor, and closing the window dropped it on the ground while the reply barely mentioned it.
The stack now goes back into the container, and if the container has no room either, the reply
names what was tossed. `/withdraw` and `/grave` report what actually reached the pockets. Items
that differ only in their data (filled maps, written books, renamed items) are no longer clicked
onto each other in chests, so the server stops swapping them and the replies count right. This
patches mineflayer's inventory plugin and prismarine-windows' click prediction.

## 2026-11-08: blocks in a corridor wall and logs overhead are in reach

Walks that end beside a block to dig judged the block's faces from the corner of the cell the bot
stood in, and measured reach from the feet to a point above the block, so they turned down some
corridor walls and logs overhead. mineflayer-pathfinder's `GoalLookAtBlock` now measures reach from
the eye to the block's centre and picks the faces the bot can see from the cell's centre. Mining,
gathering and tidying now end their walk beside a block in the wall of a 1-wide corridor on any
side, and below a log 3 or 4 blocks above the feet. A walk to a floor block far out on flat ground
ends one cell closer.

## 2026-11-07: bucket pours land in the cell they aim at

A bucket poured with `use` into an empty cell aimed at the cell's centre, and the fluid could land
in a cell beside it. The pour now aims at the face of a seen block beside the cell, the one the
fluid rests on, and lands in the target cell. With no such face in reach it walks closer, and
refuses if it still finds none. `/digat` walked back into a trench or tunnel it had just dug, and
now ends its walk on ground it didn't dig whenever such ground lies in reach. `find` searches
nearest the bot first, and a search that stops early says `partial: true`. An `/enchant` whose
click failed left the item on the cursor until the window closed, and now puts it back in its
slot. A walk whose plan came back empty short of the goal left that goal set, and now clears it.

## 2026-11-07: useon takes turns over the animals

Feeding cows with `useon` fed the same cow on every call, though it was already in love and took
nothing. Breeding food and shears now go to the nearest animal that hasn't had them in the last 5
minutes, calves and sheared sheep are left out, and `at=x,y,z` names one. A use counts only when
the server answers it: hearts for breeding food, the wool coming off a sheep, a mooshroom turning
into a cow, and the item's count going down for anything else. An animal the walk can't reach is
passed over while the bot stays near where the walk failed, and the walk judges only ground the
bot has seen.

## 2026-11-07: chests stacked three high open on the top row

Storage chests stacked three high could not be opened on the top row. From a step away the walk to
them planned for 10 s and gave up with "Took to long to decide path to goal!", since no floor cell
lies within 2 blocks of a chest 2 above the floor. The walk to a chest now ends where the eye is
within 4.2 blocks of the chest's centre and sees one of its faces, the reach digging and building
use, and it opens without a step when that already holds.

## 2026-11-07: the bot sees farther in the dark and at night

The bot's sight in the dark was tighter than a player's: 2 blocks at light 0, 12 on open ground at
midnight, and shapes only within 4. Screenshots from a 1.7.10 client at medium brightness showed a
dark face as bright 32 blocks out as 2 blocks out, and moonlit open ground as bright as a hall at
block light 6. A thing now shows 4, 4, 6, 8, 16 and 24 blocks out at light 0 to 5 and at any
distance from light 6, open ground at midnight shows at any distance, and in the dark the bot
makes out air, water and solid within 16 blocks.

## 2026-11-06: todo items and waypoint notes hold 400 characters

A 243-character todo item was refused at the 200 cap, and long waypoint notes were cut, so the
pilot shortened its plans until their detail was lost. Both now take 400 characters and come back
whole where the pilot reads them, with file paths still hidden. A memory note over 300 characters
gets the memory note's own message, and a second `wait_events` while one runs says about when the
running one returns.

## 2026-11-06: a body held in a bed is not reported stuck aloft

A bed click the server answered without a sleep packet left the body lying above the floor, and
after 2 s idle the unstuck reflex reported it stuck off the ground. The bed the server holds the
body in now counts as carried, like sleep. The mining manual also says how to fell a 2x2 jungle
trunk from inside.

## 2026-11-05: tool replies are logged under their tool-use id

A tool call that Claude Code moved to the background left no reply in the transcript, so what the
tool answered was lost. With `GOLEM_REPLIES` set, the MCP server appends the reply of every tool
call that carries Claude Code's tool-use id, result or error, as a JSON line under that id before
it sends the reply.

## 2026-11-05: a goto without y aims at the floor nearest the bot's height

A goto to x and z without y aimed at the top of the column, the leaf canopy of a jungle tree 20
above the ground, and planned toward it until the planning timeout before it ended with no path.
Without y the goal is now the seen floor nearest the bot's own height, at any distance, and a leaf
top counts only when the bot has seen the column nearer its own height. A column the bot has seen
no floor in is walked toward until it has.

## 2026-11-05: a bed someone sleeps in is refused by name

On a 1.7.10 server a click on a bed another player sleeps in came back `ok`, because that server
sends the clicker no answer, and the bed's `occupied` state on the client stays stale. A click on
a bed where a player lies asleep in sight is now refused with that player's name, before the walk
and again after it. Bed replies through a 1.7.10 server no longer show `occupied`.

## 2026-11-04: a note, todo or book write survives a reader

On Windows a memory note, todo or book write failed when another process was reading the file at
that moment, such as a tool listing the notes during a run. The write now tries again for up to
half a second while the file is held open, and fails only if the reader keeps it longer.

## 2026-11-02: a walk toward a swelling creeper is refused

A pilot walk carried the bot toward a creeper that was already swelling and lowered its guard on
the way. A walk whose path comes nearer a creeper seen swelling within 7 blocks, or a fuse heard in
the last 1.5 s (4 s for TNT), is now refused with the fuse's direction, and the guard stays up. A
walk away from it goes ahead. Gather, tidy and the build verbs treat the refusal as temporary: the
block, drop or cell waits for a later pass or a rerun, and the reply names the fuse.

## 2026-11-02: fewer stalls while the bot sprints away

While the bot ran, the combat reflex rebuilt the air flood that decides what it can see every
600 ms, in one go. It now builds the next flood ahead of time, 4 ms at a time, from 2 blocks ahead
along the run. In a 15-block flee from a creeper on the testbed the bot stalled for more than
50 ms 2 to 4 times, against 5 to 7 before.

## 2026-11-02: follow walks on down a staircase

Following a player down a lit staircase, the bot stood at the top of a flight for up to 30 s
while the player waited below. The step's lip hid the stair under it, the search found no way, and
the pathfinder planned again only once the player moved. Follow now searches again from where the
body stops. At the top of a flight it first walks to 0.2 short of its cell's edge toward the lip
and looks down. On the test staircases the stall fell from about 30 s to under 3 s.

## 2026-11-02: a creeper flee takes cover behind the house door

A creeper caught the bot just outside its lit house at night. The flee found no safe cell and held
still, because it read the door as a wall and the dark yard as unknown. With no room to run, the
bot now takes cover behind a wooden door it shuts on its way in, before the creeper swells. Under a
lit fuse only walls count as cover. Open ground under the sky counts as known for the flee, so a
night flee also crosses surface it never saw lit.

## 2026-11-02: the bot sprints only where it looks

Fleeing a creeper right after a fight, the bot kept its head on the mob and sprinted the other way,
which no player can do. Sprint now reaches the server only while forward is held and the look the
server sees is within 45° of the walk. A flee turns the head to its run at fight speed, and the
pathfinder waits at a gap's edge until the look lets the sprint jump through.

## 2026-10-31: a body wedged into a block is lifted onto its top

On farmland trampled to dirt the server held the bot's feet 1/16 inside the block and corrected
every move back, so it could neither walk nor jump, and `dig_stair` dug the field. The bot now
stands on the top of a full block its feet are at most 0.15 into, raises an unstuck event when idle
and stuck, and `dig_stair` starts from that top, refuses with no footing and stops short of
farmland and crops.

## 2026-10-31: the bot swims up out of deep water and keeps its head above it

A body on the bed of water 2 deep could plan no way out, and its drown reflex let go of jump 4 s
after surfacing, so it sank and bobbed on the bed. The pathfinder now swims up a cell from water
with water above it, and the drown reflex holds jump until the body stands with its head above
water, a walk sets a goal, or something else takes the legs.

## 2026-10-31: mine and gather leave built logs standing

A `mine` for logs with radius 32 walked about 46 blocks from its start and cut a log that held up a
base. `mine` and `gather` now count their radius from where they start, skip logs whose group
touches a build block or shows no leaves in sight and count them in `skipped`, and their walks no
longer cut such logs. `natural: false` takes every log as before.

## 2026-10-31: item and block names match whole words

A `withdraw` of `stick` took a sticky piston. `withdraw`, `deposit`, `toss` and `grave` take an
exact item name or whole underscore-separated words of exactly one item name, show the name taken in
`asked`, and refuse a name that fits several items or none, naming candidates. `eat` takes only an
exact food name. Block names for `find`, `goto`, `mine` and `gather` take the exact block or every
block holding the name as whole words, so `log` still takes every log while `cobble` is refused.

## 2026-10-31: gather stops when cancelled and leaves unripe crops standing

A stopped gather walked on to its next pick, and a `gather` or `mine` of potatoes walked until the
planner gave up and dug nothing, since a crop has no collision box for the walk's line-of-sight goal.
A gather now checks for a cancel before each walk and dig. Blocks without a collision box are dug
from within reach and their drops picked up, and unripe crops are left standing and counted as
`unripe`.

## 2026-10-31: the fire reflex holds the hand until its pour ends

A chest, a book, a meal, an equip, a goto or a stop asked for while the fire reflex poured its water
bucket took the hand or the legs, so the water stayed on the ground. The pour now holds the hand until
it ends. Those actions are refused with a hint to retry, a stop leaves the pour running, a goto at the
food floor walks on without a meal, and the combat tools are not held back.

## 2026-10-31: the bot jumps out of deep water onto a shore at its surface

The pathfinder planned no way out of water 2 deep onto a shore one block above the water the body
floats in, because water has no top and the jump was measured from the bed. With both the feet and
the cell under them in water, the jump is now measured from the feet. A body that has sunk to the
bed still finds no way out.

## 2026-10-31: goto takes the open leaf of a double door

With one leaf of a double door open, goto planned through the closed leaf and clicked it open. The
planner now charges a step through a door or gate 2 more when its panel stands across the way, so a
walk takes the open leaf without a click. With both leaves closed it still crosses one leaf with one
click.

## 2026-10-31: the bot walks through double doors and ends a walk that loops at one

A goto went back and forth beside a closed oak double door for 91 s without a click, until the pilot
stopped it. A walk now counts the pathfinder's stuck resets beside a door it sees, and three that
bring it no nearer the target run the doorway drill. A second trip, or a drill that cannot cross,
ends the walk with reason `door` and a hint naming the door, the seconds spent and the partner leaf.
The drill finds a door's partner leaf from the hinge of its upper half, takes an open leaf without a
click, else clicks the nearer leaf with the partner as the fallback, never clicks an iron leaf, and
leaves a tried leaf open until the drill ends. Goto planning reads the block under the lower half of
a door the bot knows as solid, since a door stands only on a solid top, so a door under a lintel no
longer leaves every walk through it without a path. A walk that finds no way past a closed iron door
in sight between the bot and the target, its panel across the way, now names that door and says it
opens only by redstone, in place of the generic no-path advice and after the dig advice of `walled`.
The path log names the first door a plan clicks.

## 2026-10-31: goto makes out shapes in the dark, and lava shows by its glow

In a lake at night every goto failed with `no-path` or `unseen-way` while the bot sank to oxygen 8,
and in a cave `find` named no lava that `gaze` saw 3 blocks out. Goto planning now makes out air,
water, a ladder and solid blocks within 4 blocks of the eye, lit or not, by their shape alone: such a
cell shows no name and no ore, and a walk never digs or opens it. A goto now climbs a ladder it makes
out in the dark within 4 blocks, as it would a ladder it has seen, and the goto precheck calls a way
past a dark wall it knows only by shape unseen instead of reachable only by digging. A walk out of
water 2 deep onto a level shore still finds no plan. Lava shows by its own glow to `find` and `gaze`,
and `find` reaches past the nearest 256 candidates, since only those with an open face within their
light's reach use up its 256 sight lines.

## 2026-10-31: the bot pours its water bucket when it burns

A burning bot only took the damage, though a water bucket in its pockets puts the fire out. A new
fire reflex pours the bucket at the feet of a burning body on the ground and picks the water up
again, and a `fire` event says how it went. It stays off in the Nether, in water, in lava, in rain
where the biome rains, in bed, while a bunker is built, during a sole claim on the hand, and while
another reflex or a combat flee, cover or hold keeps the legs. A pour it could not pick up again, or
one that left the body burning, rests the reflex for 10 s. A melee swing waits for the hand the pour
holds, and the pour's water raises no world change and no current alarm.

## 2026-10-31: smelt picks its furnace and toss spans stacks

`smelt` always took the nearest furnace in sight, so furnaces stacked two high needed a pillar, and
it could not top up fuel alone. `toss(count: 192)` dropped one stack, and the next walk picked it up
again. `smelt` now takes `at`, walks to within 4 blocks of the furnace, in click reach of one stacked
two over the floor, and refuses a remembered furnace in a chunk too far to load. Without `item` it
loads only fuel, `count` items or what the input in the furnace needs, reports them as `loaded` and
refuses when it can add none. The reply names the fuel in `burning` only when the flame's fuel is
known. `toss` now spans stacks, one throw per stack, and stops between stacks on a `stop` or a reflex
move. It then steps back more than 3 blocks from the drop, ending within 1 block of its height and
never crossing the drop, else says why it could not in `stayed`.

## 2026-10-31: the bot forgets a bed it was moved off

A bed action sends `leave_bed` only while the body is still within half a block of where the server
put the sleeper. A body moved off that spot since (knockback, water, a fall) forgets the bed without
a packet, because a `leave_bed` sent awake teleports the body back beside its last bed.

## 2026-10-30: the pilot keeps its plans in books

A session ended mid-build with no turn to hand over, and the plan agreed in chat was gone. The new
`book` tool turns the books and quills the bot carries into notebooks: page 1 names the notebook,
`list` and `read` show the pages, `write` replaces one page, `new` starts a notebook in a blank book
and `restore` writes the pilot's copy back into a book. The bot keeps that copy in the file
`GOLEM_BOOKS` names and reports a page that differs from it, since any player can edit a book and
quill. A write over such a page is refused unless the pilot passes `over` or writes the page's own
text. The bot edits a hotbar book where it lies and moves a pocket book only into an empty hotbar
slot, because the server swaps two books where the client predicts a merge. It sends the edit packet
itself, because mineflayer's `writeBook` sends a packet 1.21.11 cannot encode, and counts an edit as
written only once the server sends the edited book back with the new pages. The manual topic
`notebook` says when to write and where the books go.

## 2026-10-30: memory notes hold 30 of 300 characters and take updates

A session ended mid-build with no turn to hand over, and the plan agreed in chat was lost with the
pilot's context. Memory now keeps 30 notes of up to 300 characters, and `note` takes
`action: "update"`, which replaces a note's text by id and keeps its id and who. The memory manual
tells the pilot to write a plan down the moment it is agreed.

## 2026-10-30: the bot leaves a bed the server holds it in

A bed used while another player stayed up kept the bot asleep on the server while it walked off on
its own screen, so every chest and furnace window timed out after 20 s and `stop` did not clear it.
The bot now tracks the bed it sleeps in from its own bed click and the server's answer, shows it as
`sleeping` in `state` and sends `sleep` and `wake` events. Every body tool, click and window, and
every walk a reflex or a follow starts, first leaves the bed and waits up to 3 s for the server to
stand the bot up, else refuses with `in bed at x,y,z`. A reflex strike or item use is dropped while
the bot is in bed, and `stop` or a death forgets the bed. On a 1.7.10 server a window 6 or more
blocks from the feet is refused by name instead of timing out.

## 2026-10-30: tunnels and stairs name the ore they pass

A tunnel passed redstone in its floor without a word. `dig_tunnel` and `dig_stair` replies now carry
`ores` as `goto` does: the veins within 4 of the way that the bot saw lit or touched, floor and
ceiling included, and did not dig, also when the job stops before its first step. The progress line
and the done event count the ore the tunnel dug as `found`.

## 2026-10-30: goto keeps a food floor and eats on the way

A long goto cost about 15 food, sprinting and sprint-jumping down to food 2, and `eat` was refused as
busy while it ran. No walk sprints at food 6 or below any more, flees included. A goto sprints, and
any walk sprint-jumps, only above food 14 (a goto in a fight sprints from food 7). A goto at food 14
or less plans and walks without sprinting and stops to eat safe food when no fight, hostile in sight,
job or rescue needs the body or the hand. Its reply lists the meals in `meals`, and `hungry` says why
it ate no more.

## 2026-10-30: bucket use waits for the bucket, and placeitem and digat stand clear

A water bucket poured on an air cell answered that nothing changed, though the water showed a moment
later and the bucket was empty. A bucket use now counts once the bucket in the selected hotbar slot
turns, waiting up to 20 server ticks, and names no block for the cell while its update has not come.
Laying a floor cell by cell, `placeitem` refused because the bot stood in the cell. It now walks to a
stand clear of the cell and centres a body that still hangs over it, and `digat` stands off the cell
it digs and out of the way of a fall the dig sets off.

## 2026-10-30: the task in progress survives a restart

After a restart the pilot followed an old, generic todo item instead of the task it was finishing,
since nothing marked that task. The `todo` tool now takes the action `current`, which marks one open
item as the task in progress. The list and the boot reply show it first, with the time since it was
marked, until it is done or dropped.

## 2026-10-30: hurt events name starvation by the 1.7.10 rule

A hurt event called any small hit at food 0 starvation, so on a 1.7.10 server a hit the bot could
not name read as hunger even at a health or a damage the server never starves at. It now names
starvation only for a hit of 1 at a health the server starves on its difficulty, the rule the bot's
other hit naming already used. The 1.7.10 manual now says how the bot names drowning, cactus,
starvation and knockback hits.

## 2026-10-30: the buried rescue keeps its hand

While the buried self-rescue dug the bot out, pilot routes, the combat reflex and `stop` could swap
the tool in its hand or end its hold on the hand, and two failed digs left the bot held stuck in the
block. While the rescue or a bunker build runs, routes that use the hand now refuse with `busy` and
name what they skipped: before they walk or act, between their equip and their click, and when the
rescue stops their walk. A transfer or a meal already under way stops before its next step and says
what it got done. The combat reflex neither swaps the hand nor moves the body during a rescue, `stop`
leaves the rescue's hold alone, and `equip` still puts on armor.

## 2026-10-30: the buried rescue follows 1.7.10 suffocation

The buried self-rescue judged a head by the 1.21 full-cube rule, so on a 1.7.10 server it dug out of
redstone blocks, TNT, glowstone and retracted pistons, which do not suffocate there, and stayed put
in soul sand and spawners, which do. It now follows the 1.7.10 rule. A head block that takes longer
to dig than a rescue may run, obsidian by hand for one, gives up at once and holds until the block
or the body changes, where the rescue used to restart the dig after every 30 s timeout. Once the
head is clear, a feet block too slow for the time left ends the rescue instead of holding the legs.

## 2026-10-30: replies name only the blocks in sight

Replies and decisions that named a block (lava, water, doors, floors, canopy, plan risk) went by
the cell as the bot remembered it, so a block changed out of sight was named as it was. They now go
by what the bot sees right now, while remembered geometry still plans walks, pillars and dig-ins.
Bunker pillars keep remembered ceilings and walls. A swim that starts afloat stays afloat over
water out of sight. `/map` answers `underground: null` when no cover is in sight. Doors, gates and
trapdoors out of sight no longer reveal whether they are open: hearing and flee checks treat them as
unknown, and `/passages` walks only wooden doors and gates, which open either way.

## 2026-10-30: digs stop only for gravel, sand, lava and water in sight

`digat`, `dig_tunnel` and `dig_stair` refused or stopped for gravel, sand, lava or water the bot
remembered but could not see at that moment, which a player at the keyboard cannot know. They now
decide on what is in sight. `anyway` lets `digat` dig under gravel or sand in sight, and lets
`dig_tunnel` and `dig_stair` dig through it and dig out what falls into their way, up to 8 times a
step. A `mine` refusal under such a column names the `digat` call that takes the fall. Before each
step both jobs wait up to 2 s for falling blocks to land and stop when one is still falling.

## 2026-10-25: line of sight follows block shapes

A drop on a slab floor read as out of sight to the bot standing on the same floor, since every block
with a collision box blocked the bot's line of sight. The line now passes beside and over partial
blocks such as slabs, carpets, stairs, fence posts, open doors and chests, and is blocked only where
it meets a block's shape. Soul sand, mud, honey blocks and powder snow look like full cubes and
block it across the whole cell. Snow blocks it up to the top of its layers, and fences, walls and
fence gates block it only up to 1 block high, though they stop a body at 1.5.

## 2026-10-25: item frames hang on the wall the pilot names

A frame placed in front of a chest went onto the floor's top face, which a 1.7.10 server refuses, or
onto a block across the cell, and calls reported a failure for frames that had hung. `placeitem` now
takes `face` as the wall a frame hangs on, a chest included, never clicks the block below a frame on
a 1.7.10 server, and counts a frame as placed once the server spawns it in the cell, naming the wall
and facing the server set. It refuses a face that already holds a frame in sight, and without `face`
on a 1.7.10 server it picks a wall that holds none. `strike` and `useon` take `at` to pick a frame
by its cell, and `entities` names what each frame holds. Before acting on a frame, `strike` and
`useon` walk to a spot where its face is in swing reach. They say so when no spot in walking reach
puts it there, and say the walk ran out of time when their time, or the path search's think time,
ran out before the body stood in reach. A `strike` that empties a frame waits for the drop to come
to rest, walks onto it, and says it picked the drop up only once the drop has left the floor and the
inventory gained it. Otherwise its reply says what became of the drop, for example that it merged
into another item, was still moving when time ran out, or lay out of walking reach.

## 2026-10-25: the bot knows its own chat by its current name

The chat log dropped the bot's own lines by the name it logged in with. On a server that shows the
bot under another name, its own lines would come back as another player's. The log now compares each
line's sender with the name the server gave the bot when the line arrives, and the spawn log line
names it too.

## 2026-10-25: branch mining in the mining manual

The mining manual gains key rules and a section on branch mining: one level with the feet at y 11 or
12, a main tunnel from a hub with a branch every 3rd block on both sides, and a branch that ends
where it opens into a cave, lava or water. `dig_tunnel` and `dig_stair` replies carry those key
rules, and the floor-digging line follows how `digat` and `mine` step off a block or dig it in
place.

## 2026-10-25: the perception manual reads dark caves by shape

The perception manual said a dark cave shows only the 2 blocks around the bot. It now says that
`section` and `passages` read a dark cave's shape, and no longer lists them among the tools that
need a lit block.

## 2026-10-25: positions name the cell

Chat lines gave the bot's and the speaker's positions rounded, so a body at the centre of its cell
read as the cell to the east or south, and gotos to those coordinates ran into the wall. Chat `me`,
`where` positions, last-seen crumbs and the pulse's position now name the cell the body stands in,
as the F3 block coordinates do.

A goto to a stone cell beside a tunnel was refused as an unseen way, with the target itself as the
edge, and the pilot lit torches and pillared to reach a cell it could already see. A goto whose
asked cell is known and solid, with no stand cell near it, now answers `solid` with the block's
name, so the pilot picks the open cell beside it.

## 2026-10-25: dark caves show their shape

In a dark cave `passages` and `section` called openings sealed, because unlit cells counted as
unseen. Unlit cells in line of sight now give shape only: `section` draws them as dark open or dark
solid and reads floors and walls from them, and `passages` counts them as exits or walls. Block
names, ore, water, slopes and walk-to cells stay lit-only, and a closed door in the dark reads as a
wall whatever it is made of.

A player walked the bot past ore in plain view without a callout, since the passive ore sweep ran
every 4 seconds. The sweep now runs each second while the body moves underground, and every 4
seconds otherwise.

## 2026-10-25: mining jobs keep the drop and use the best pick

A tunnel and a stair dug with a stone pick broke gold and redstone ore without a drop and counted
them as mined, and wore a stone pick down while an iron pick sat in the inventory. The harness now
holds the best pick up to iron that harvests the block, and a diamond pick only where nothing lower
harvests. A job leaves wall ore its held pick cannot harvest in place and lists it under `skipped`.
It stops at such a block in its path with a reason naming the block and the pick tier it needs, and
counts only ore it dug with a pick that harvests it.

## 2026-10-24: floor ore gets dug from beside it

Mining ore in the floor, the bot dug the block it stood on and dropped into the hole, with `digat`
and with `mine`. `digat`, `mine` and `gather` now walk to a cell beside such a block that has a
solid floor, centre the body there and dig from it, and their walks no longer end on top of the
block. If the body stands on the block and no cell beside it holds the body, such as on a pillar top
or in a shaft, `digat` and `mine` dig it in place and the body drops. `gather` skips that block.

## 2026-10-24: sprint jumps under low ceilings

The walk never sprint-jumped under a ceiling two blocks above the floor, though jumps that bump the
head there cover more ground than a sprint walk. It now sprint-jumps under a full-block ceiling, and
keeps the body on its feet on a run from under open sky into such a ceiling, where a hop would hit
the ceiling's side and stop the body.

## 2026-10-24: drop the sprint when the body stops moving

The bot kept sprinting while it pressed into a block or stood on a flee with no path, so players on
a 1.7.10 server saw sprint particles under a bot that wasn't moving. A sprint now ends after 4 ticks
that each move the body less than 0.1 blocks, and the walk, the flee and the sprint opener start
another only once the body has moved a block from there.

## 2026-10-24: one note tool with a memory for each server

The pilot had free text only in one-line waypoint notes, and wrote lessons and papercuts through two
separate tools. A single `note` tool now takes the kinds `memory`, `lesson` and `papercut`. Lessons
and papercuts go to the same files as before. Memory notes, at most 20 of 200 characters each, are
kept in the file `GOLEM_MEMORY` names, listed and dropped by id, and shown at `boot` under a label
that marks them as data. A file over the caps reads as unreadable instead of reaching the pilot.

## 2026-10-24: signs hang on the wall the pilot names

A sign placed in front of a chest hung on the block across the cell, and reading it back showed
every line as "[object Object]". `sign` now takes `wall` (N, S, E or W) to hang the sign on that
wall of the cell, even over a floor, and its reply names the wall and the facing the server set. It
holds the hand against the guard reflex as `placeitem` does, and `blockat` shows each sign line as
plain text.

## 2026-10-24: manual topics follow the server's mods

The MCP server withholds the manual topics that apply only on some servers unless `GOLEM_TOPICS`
names them, so the pilot reads only the topics for the server it plays on. The gravestone rules
moved from `death` into the gated topic `graves`, and the `grave` tool's key rules come from there.
`death` keeps what holds on every server. The topics are picked from the server's mod list by the
launcher (outside this repo).

## 2026-10-24: equip puts armor in its slot

Putting on a helmet took `equip(name: "iron_helmet", dest: "head")`, while a shift-click needs no
slot. `equip` without `dest` now puts a helmet, chestplate, leggings or boots in its armor slot, an
elytra on the back, and anything else in the hand, and the reply names the slot. Like a shift-click,
it refuses when that slot already holds a piece and names the worn one. An explicit `dest` swaps the
worn piece as before.

## 2026-10-24: /chat can wait for its queue

`/chat` takes `wait=1`, which answers only once every queued chat line has been sent. A client that
is about to stop the bot can wait for its last message to go out instead of guessing how long the
queue needs.

## 2026-10-23: chat lines carry where the speaker is

The pilot answered the owner's chat with a place far away while the owner stood right in front of
the bot. Chat and whisper lines now carry where their speaker is, as far as the bot can tell (an
exact position, distance and bearing in sight, a rough distance and bearing by nametag, the last
place it saw them, or `unseen`), and where the bot stood when the line arrived. Every read of the
chat log, in `/tick`, `/chatlog` and `wait_events`, gives each line its age in seconds, so a
replayed line no longer reads as current. `/boot` names the players on the tab list (at most 20,
plus a count of the rest) and gives the dimension and, while the sky shows, the time of day, the
same way `/state` does.

## 2026-10-23: one withdraw call takes several stacks

Sorting chests took one withdraw call per stack, and the pilot repeated an item name inside one call
to take more. The withdraw text now says that count may span stacks. A withdraw without count takes
one stack of the item (16 ender pearls, a single sword) instead of 64 items, and the deposit text
says that no count puts everything in. Both wait up to the longest route timeout, since one call can
move many stacks.

## 2026-10-23: goto refuses long swims, and pillar keeps the legs under water

Three drownings followed long gotos that hopped toward a far waypoint or into a lake without
checking the swim, and a pillar under water was cut off by the drown reflex. A goto, and each hop of
a far one, now refuses a plan that swims more than 3 blocks of deep water unless accept is given,
and a goto that starts in water swims out to dry ground unrefused. The step into deep water costs as
much as a step through it for goto and collect, so a bridge or walkway beside a lake wins over a
swim, and a shallow ford keeps its cost. While a pillar gains a level every 3 s the drown reflex
only raises its alarm, and it takes the legs again on the first reading after the pillar stalls or
oxygen falls to 3.

## 2026-10-23: dig jobs survive a broken pick and falling gravel

The held stone pick broke mid `dig_tunnel`, and the job ended "cannot advance: nudge stalled" with
spare picks in the pockets, never naming the broken one. On 1.7.10, `dig_tunnel` and `dig_stair` now
wait for the server's answer to each dig. A block the server sends back is dug once more after a
fresh equip, and a block sent back twice stops the job, naming the block and the held item. A swap
to a spare pick raises a `mine` event naming the broken pick and the spare.

After `dig_stair` stopped on falling gravel, a `dig_tunnel` toward the same spot let the gravel bury
the bot's head. `dig_tunnel` now stops on gravel or sand that a face dig lays bare over its passage,
and short of such gravel it already knows of. `dig_stair` going up also checks the cell above the
one it digs over its head. After a gravel stop, either job steps one cell back when the body can
stand there.

The suffocation rescue dug the head block in place, so each dug gravel block let the next one fall
in, and the bot lost 15 HP before it walked out. A body whose head is buried now steps to a known
open cell beside its feet whose floor is a full block, the cell it came from first. It digs the head
block only when no such cell exists or the step fails.

## 2026-10-23: the sample pilot memory system is removed

The sample pilot memory system in `examples/`, a tiered markdown graph with a validator, is gone,
and the README no longer links it.

## 2026-10-22: chest moves at a player's pace

The owner watched the bot empty a chest and called it inhuman: every stack moved in the same tick as
the one before.

`withdraw`, `deposit` and `grave` move one stack per mineflayer call and wait 300 to 450 ms between
calls, never inside one, where a combat equip could swap the item on the cursor. A container that
closes during a pause, or a fight that starts, stops the move, and the reply names what it took. The
three routes refuse during a fight. A `withdraw` count reaches past the first matching stack.

## 2026-10-22: follow wakes on a stop

The pilot answered "lead the way" with `follow` and slept in `wait_events`. Nothing fired on
arrival, and the bot trailed the player for 47 s until the player's chat woke the pilot.

A follow sends one `follow` event once the player in sight has stood within 1.5 blocks of one spot
for 5 s, counted only while the bot is near them, and keeps following. It fires again only after
the player moves more than 1.5 blocks from that spot. A stop seen only by the nametag never counts,
and a fight or a lost sight restarts the 5 s.

## 2026-10-21: combat stays inside the walls

Indoors at night, a skeleton outside the wall of a closed room counted as a close threat, and
`strike` walked the bot out the door after it. Flees and cover moves then kept it outside.

Combat weighs a hostile by whether it can walk to the bot past the walls and closed doors the bot
has seen. `strike` and the vanguard chase go only for a hostile the bot can walk to, never through a
closed door or down a drop it can't climb back, and `strike` names the wall when it refuses. Drops
after a kill are picked up only where a short walk reaches them. A walled-off mob is watched until
it hits, except a ranged mob in sight within its range, and stays out of the pack count. Cover stays
on the bot's side of the wall. Water, carpet and an unseen field don't read as walls, and walls the
bot never saw count as open. Livestock is still struck over a fence.

## 2026-10-21: doors and beds on a 1.7.10 server

`activate` on a door's upper half answered `open:false` while the door had opened, because the reply
read the server's echo of the clicked half. Door and gate clicks wait up to half a second for the
toggle. A `goto` through a closed door clicked it twice in one tick, shut it again and stalled. It
sends one click per toggle, walks through and closes the door behind it.

`craft bed` answered unknown item, and `craft white_bed` reported nothing made while a red bed
landed in the inventory. That server has one bed, every 1.21 bed name crafts it, and the reply names
the bed it got.

## 2026-10-21: building tools name their cells and blocks

- `place` of a crafting table answered `on:` with the cell under the table, and the pilot hunted for
  the table with `blockat`. The reply adds the placed cell as `at:`.
- `roof` failed every cell with "no block in pockets" while the bot carried 129 cobblestone, since
  the default roof block is oak planks. A failed cell names the missing blocks, such as `no
  oak_planks in pockets`.
- The pilot passed `roof name:"house_floor"` as a label. The block parameters of `build`, `outline`,
  `walls` and `roof` describe themselves as a block and name their default.

## 2026-10-21: seeing in the dark

Underground beside fresh torches, `scene` read "Dim (light 0)", `blockat` could not see the middle
rungs of a ladder shaft from either end, and `goto` found no way back up a dark stair the bot had
just walked down. `scene` reads the feet by the same light estimate as `blockat` and `find`.
Ladders, scaffolding and vines count as open for sight, so a rung shows from inside its shaft while
a ladder buried in rock stays hidden. Every cell the body passes and every block it stands on is
remembered as seen, so a walked stair stays walkable in the dark.

## 2026-10-21: time underground

Underground the pilot guessed midnight at midday, because `scene` and `state` told the time only
with the sky in sight. Both say when the bot last saw the sky and the phase then ("last saw sky ~10
min ago, day then"). A clock in hand tells the time anywhere in the overworld and nothing in the
Nether or the End.

## 2026-10-21: dig jobs stop when the last pick breaks

`dig_tunnel` went on after its pick broke and mined stone by hand until a nudge stalled. Both dig
jobs end with "no pickaxe left (tool broke)", and a pick too weak for a block still digs on. The
jobs also broke into caves and farms without a word. A seen opening beside the corridor raises a
`mine` event "breached open air at x,y,z", and the job carries on.

## 2026-10-21: event line and combat gate

The pilot chained 64 placements in one turn and learned of nightfall, two hostiles and a whole guard
fight only afterwards. Every bot reply but a `tick` ends with a line naming the event kinds no
`wait_events` or `tick` has shown yet, counted and in arrival order.

A batch of 9 placements ran while the guard reflex fought a zombie. The reflex put the sword back in
hand every 250 ms, the placements swung at the floor, and 6 timed out. World work (every body tool
but the fight, escape, eat and equip tools) is refused while the combat reflex fights, flees, takes
cover or scores a threat, unless the body sits in its own bunker, and while a fight event under
60 s old is unread. A placement, a dig or a meal holds the hand until it ends, and the sword waits.

## 2026-10-21: calm head while walking

Players saw the bot's head twitch on every path, since the pathfinder turns it to each next block: a
zig-zag diagonal turned it 456° in 60 ticks. Other players see an eased gaze 4 blocks ahead along
the path, with a 12° deadband and at most 45° off the walking direction, and the same walk turns it
45°. A forced look, a dig, an item in use or a bite of food shows the real look.

## 2026-10-21: todo priorities

The owner's urgent requests sat under older small ones in a long todo list. An item carries a
priority (high, normal or low), set at `add` or later with `priority`, and the list shows high
first, oldest first within a level.

## 2026-10-19: version split and live-play fixes

The bot speaks 1.21.11 by default, and `GOLEM_MC_1710=1` switches it to 1.7.10 rules for a Forge
server behind ViaProxy, with every 1.7.10 value in `lib/bot/legacy-1710.js`. Rules applied on both
versions follow the server: the hoe on leaves and hay, the sneak and creeper eye heights, lightning
explosions, and chat at 256 characters on 1.21.11 and 100 on 1.7.10.

- The prismarine-viewer fed raw chunks and every entity position to anyone on any interface, with no
  token. Nothing used it, and it is gone, together with its tools
  (`tools/entity-registry/convert.js`, `tools/blockstates-standins.js`, `tools/viewer-qa/`) and the
  upstream leftovers (`BLUEPRINT.md`, `MINDCRAFT-SALVAGE.md`, `backup.sh`, the vault tool). `/pov`,
  `/record` and `/stream` answer that the route is disabled, and `/batch` is gone. The README is
  rewritten for a newcomer.
- `dig_stair` stalled while the combat reflex stayed on a spider 27 blocks off across a ravine,
  still "CONFIRMED (it hit me)" long after. A mob that hit the body stays confirmed 20 s after its
  last hit, longer only while it is in sight within melee reach.
- A creeper by the base dragged the bot back three times: each `goto home` planned past it, and the
  flee pulled the bot 15 to 25 blocks onto ravine edges. A goto plans around a watched creeper,
  outside the stance's flee distance plus 3. When the only way runs past it, the reason is `creeper`
  with its cell, and `accept` walks it anyway.
- On 1.7.10 ladders dug with an axe never dropped, and a later placement found the cell "occupied by
  ladder" while `blockat` said air. mineflayer finished the dig in about 100 ms where the server
  needs about 575 ms with any tool. A ladder digs at hand speed there, and `digat` answers once the
  server's block update arrives, `unconfirmed` after 1.5 s without one and `toolBroke` when the last
  use empties the slot. Durability counts the uses left, the breaking one included.
- On 1.7.10 the server hung a ladder on whatever wall it picked first, so a shaft left its wall at
  the first rung. A ladder goes against the wall `face` names, else the wall of the ladder below,
  else the first solid wall, and a cell without that wall is refused. `sign` refuses a walk over 16
  blocks or a drop over 3, as `placeitem` does.
- `useon` on an item frame answered "used wheat" while the pilot believed the frame held its sword,
  and bone meal on the farmland under a crop said ok and grew nothing. `useon` replies with what the
  server shows in the frame, `strike` knocks the item out and walks to the drop, and bone meal aimed
  at the soil clicks the plant above it and replies its stage.
- On 1.7.10 `craft(ladder, 3)` answered made 3 while the sticks still showed, and birch planks
  turned into an oak button the reply never named. A table craft waits up to 500 ms for the server's
  inventory update and counts after it. A 1.21 wood name the server knows as one item crafts that
  item and says so, and every `<wood>_fence` maps to `oak_fence`. A 2x2 recipe whose table is out of
  reach crafts in the inventory grid.
- `gaze` called a torch-lit stair too dark to see. prismarine-chunk 1.40.0 read light arrays as
  big-endian longs, so each cell of a 16-block row took the light of another, and a sealed stair
  read daylight. `patches/prismarine-chunk+1.40.0.patch` reads them as nibble bytes, and the bot's
  light matches the server's. A 1.7.10 server sends no light after a block change, so there the bot
  relights for itself.

## 2026-10-18: no-path replies name what blocks the way

- The chest opened and sounded once per item kind the pilot moved. `withdraw` and `deposit` take up
  to 8 names separated by `|` in one open and name the ones that matched nothing.
- The pilot heard "LAVA W ~6" with only a zombie around and reported lava. On 1.7.10 the only lava
  sound is the fizz of lava meeting water, which a burning mob going out also makes, so there it
  reads `lava or fizz`. The perception manual gives the hearing ranges (about 16 blocks for most
  sounds, 64 for explosions) and says a sound never tells who caused it.
- Depositing "wheat" put the wheat seeds away, and the pilot dug one half of a double chest the list
  showed as one cell. `deposit` moves the exact name when it is carried, and chest lists name both
  cells of a double chest. `dig_stair` takes `steps`, since stopping the job by hand overshot.
- `goto` answered no-path at an open door, on a lit stair and at a ladder shaft, and the pilot found
  each fix by trial. A no-path reply names what blocks the way: an open door with unseen cells
  behind it, a ladder for a goal above, or the last cell before sight goes dark. `state` names a
  block the body is stuck in, `passages` marks sloped exits, and a `placeitem` that would walk over
  16 blocks or drop more than 3 refuses.

## 2026-10-15: sight follows the light, and one body call runs at a time

The pilot loop:

- Claude Code sends batched tool calls in parallel, and the bot ran them at once: two torch
  placements fought over the path and ended in a ravine, and 8 `deposit` calls sat 5 minutes in
  `[path] reset stuck`. The MCP server runs one body call at a time and refuses a second with `busy:
  goto has run 14 s`. Perception, memory and chat tools run beside it, and `stop` stops the running
  one.
- `wait_events` hands over the oldest items first, and a backlog over 50 comes on the next call
  instead of being dropped. `GET /cursors` and the wake log show a supervising process whether
  anything waits.
- A player asked "what are u working on?" while the pilot ran some 30 calls and never looked at
  chat. Every reply ends with `Unread chat: 2 lines from <name>` while chat waits unread.
- Every chat line no player wrote reaches `wait_events` as a `server` event. Deaths, joins, leaves
  and achievements wake it, at most 6 a minute, the rest arrive quietly, and repeats merge. A server
  line's text stays untrusted.
- 1.7.10 achievements arrive as achievement lines instead of an unfilled template.
- 22 of 121 wakes in one session were noise. Grass, snow and leaves changing by themselves,
  `watched:` threats and ore already called out no longer wake `wait_events`.
- The owner made about 15 requests in one session, and bread, seeds, wood and 64 ore left in a
  furnace were promised or noticed and then forgotten. The `todo` tool keeps at most 30 open items
  in the file `GOLEM_TODO` names and appends them to `boot`. An add with a `who` reminds the pilot
  to say it is queued.
- What the pilot learned in play died with the session. The `lesson` tool appends one paragraph,
  with an optional manual topic or tool it belongs to, to the file `GOLEM_LESSONS` names.
- The pilot never opened the manual in three sessions and walled a hut with chests while
  `manual/building.md` held the chest rules. `DRIVING.md` names the topic for each situation, and a
  topic's `## Key rules` (at most 3 lines) ride along on the first reply of a tool mapped to it. The
  building manual says a chest needs a free block above it and storage goes against the inside of a
  wall, where skeletons had shot through the gaps beside the chests.
- On 1.7.10 every chat line over 100 characters was cut to 100 by ViaVersion's 1.11 to 1.10 step,
  while a player's own client sends 256. A ViaProxy plugin outside this repo raises the cut, and
  `GOLEM_CHAT_MAX` sets the bot's length.
- The prompt and tool list passed their size cap, and the tool descriptions dropped what the replies
  or the manual already say.

Senses:

- `find` with `sense` gave the exact cell of iron 19 blocks behind rock, since the sensed tier
  counted any block facing air connected to the bot's pocket. The tier is gone. A block reaches the
  pilot only in lit line of sight or from the seen set, in every sense and reply.
- Sight knew only lit and dark, so a block lit at level 1 showed at any distance while one at level
  0 stayed hidden at arm's length. Sight distance follows the light at the target: 2 blocks at
  light 0, then 4, 6, 8, 12, 16 and 24, and any distance from light 7 up. Sky light follows the time
  of day, so open ground at midnight shows about 12 blocks out. A nametag still shows through walls.
- `lava_watch` backed away from lava sealed behind rock, `scene` named the surface height through
  solid cover, and the walked trail marked cells seen through walls. `lava_watch` and the trail take
  only cells the body touches or sees lit, and `scene` names the top of the cover only once the sky
  shows. `gaze` rays striking in total darkness read `too dark to see`.
- One dig in a pitch-black cave on 1.7.10 made ore show within about 25 blocks, because unknown
  light around a changed block counted as lit. Only a placed light source marks its reach unknown,
  and a dug cell takes its brightest neighbour's light minus one. Lava blocks sight, and water does
  after 3 blocks. `seen.json` carries a version, and older files are dropped.
- `use` named the block at any loaded cell, rock interiors included, and `passages` flooded through
  unseen cells to reveal a dark tunnel. Both answer only from cells the bot knows, and `activate`
  needs lit sight.
- `/section` summarised "floor: down 13-16" where the real ground lay 61 blocks down. A column
  without a seen floor reads `floor unknown at dN`.
- The body hears through shared air within 20 blocks, down from about 34.
- A chat line with "here" or "this" from a player the bot sees carries the block the player looked
  at, when the bot sees it too.

Players:

- Through the proxy `bot.players` held no entity for players the server tracked, so `where`,
  `follow` and `goto` never found the owner. Lookups find the entity by username, `entities` and
  `scene` name players, and a player named like a mob is never a threat. `where` and `follow` pass
  the same gate as `goto`: exact in sight, a bearing and a rough distance by the nametag, else the
  last sighting.
- A `player` event says when someone comes into view or leaves it, at most once per player per 30 s,
  for information only.
- After a dimension change, entities the server has not updated are left out of every scan, so a new
  mob with an old id is not taken for the one that hit.
- `follow` stays on until `unfollow` or `stop`, as the owner asked, and waits while a fight, a
  bunker or a job holds the legs. A `goto` toward a nametag walks in hops re-aimed at each one.

Walking:

- `goto` plans before it walks and refuses a plan that ends more than 2 blocks off the asked y or
  drops more than 3 at once. `accept` walks it anyway, and `preview` answers the plan without a
  step. The plan's numbers stop at unseen terrain.
- `walls`, `deposit` and other verbs sat for minutes in `[path] reset stuck`. Every walk and collect
  runs under a stall watch, 4.5 s without a block of progress or 60 s in all, and a stall replies
  `stalled at x,y,z` with the block the body presses against. The unstuck reflex acts on a stuck
  loop after about 10 s instead of 30.
- `mine iron_ore count 2` never returned while the bot stood still. `mine` and `tidy` end on
  `stalled` or `budget`, and `mine` counts a block once it is gone from the world.
- The bot wedged at the farm's oak door again and again, since the doorway drill took its axis from
  where the bot stood. The drill reads the axis from the door's state, opens a panel across the way,
  retries once and ends with reason `door`.
- The bot never walked into the owner's hut, and `walls` looped `[path] reset stuck` for 3 minutes.
  mineflayer-pathfinder aimed a door node at the cell corner behind the jamb and planned from inside
  the wall the body stood flush against. `patches/mineflayer-pathfinder+2.4.5.patch` aims a door
  node at its cell centre and starts from the free cell the body is in.
- The unstuck reflex logged "broke a pathing wedge" while the bot stayed wedged. It tries a ladder
  of moves once each: replan from the server's position, step back, open a door or jump a step,
  break the block pressed against and put it back, then stop with an event naming what it tried. It
  breaks nothing it can't put back.
- A sprint crossed the reach band between two door checks and left doors open. Door manners check
  every physics tick, iron doors stay walls, and `scene` lists the doors in sight and a 5×5 grid of
  step heights around the feet.
- Drops wedged where no body fits read `enclosed` with a hint to dig to them, instead of a plain
  miss.
- Reflexes took the legs in silence. A running job keeps its legs until a mob stands in melee range,
  and a reflex that takes them ends the job and is named in `takenBy`.

Pace:

- The owner saw the bot build very fast with its head jumping around. A forced look sweeps at 300°
  per second, 900° in a fight, instead of snapping, and placements go at least 200 ms plus up to 80
  ms apart (`lib/pace.js`). The combat stare waits until the legs are idle.
- On a straight, flat stretch the body sprint jumps and lets go before a turn, a step or a drop
  (`lib/sprint.js`).
- The owner watched the bot sprint jump across the fields and trample them. No hop starts over
  farmland or crops.
- Eating, drinking and drawing a bow stop the legs and drop attacks until the use ends, and a walk,
  sprint or attack lowers a raised guard first.

Combat:

- In one session the reflex fled a creeper about 19 of 21 times while only one blew, and flees ran a
  straight 20 blocks onto lava edges, pinnacles and ravine lips, once off the bot's own pillar at 3
  HP. A creeper 8 or more blocks off counts only when it can walk to the bot. A flee walks only seen
  cells, no step down over 3 and nothing near lava, to the safest cell 8 to 16 blocks away, and
  without one the bot stays put and guards.
- The flee ran straight away from one mob, sometimes into the next, and runs from every hostile
  within 16. The bunker digs in against skeletons, and an arrow no longer stops it.
- A zombie hit never moved the bot. Since 1.21.9 entity velocity is an `lpVec3`, which
  minecraft-protocol 1.66.2 read little-endian and mineflayer 4.37.1 divided by 8000.
  `patches/minecraft-protocol+1.66.2.patch` and `patches/mineflayer+4.37.1.patch` decode and apply
  it, and a zombie hit pushes the bot 1 to 2 blocks.

Items and building:

- A load of 69 iron ore made a 14-minute `smelt` call that ended "nothing yet" with 64 ore inside,
  and it pulled the owner's queued ore out. `smelt` loads the furnace and returns at once with
  `doneInSec`, a furnace busy with another input is refused, and `furnace` shows and takes a
  furnace's slots.
- `/craft` placed a crafting table from the pockets and picked it back up. It uses a table within 16
  blocks or the 2x2 grid. `/place` never picks a cell the body overlaps, the dig jobs take any
  filler block, and `/digat` puts a harvesting tool in hand or refuses.
- On 1.7.10 every crafted fence vanished, since the bot crafted by the 1.21 recipe and the server
  refused the result. `GOLEM_SERVER_OVERRIDES` names a file of the server's recipes, block names and
  item names.
- On 1.7.10 a death puts the items into a modded gravestone, which the proxy showed as a cobblestone
  wall. The proxy (a ViaProxy plugin outside this repo) shows it as an end rod named `gravestone`,
  the `grave` tool takes its items, and the `death` manual topic gives the rules.
- A bucket aimed at grass or a torch poured nothing, and a held bucket always takes the item use.
- The skin and cape live in `skin/`. On an offline-mode server players see them through the client
  mod CustomSkinLoader.

## 2026-10-15: one goto, and arrival means standing there

A scenario test walking onto exact cells could not pass: `range=0` at a drop's y answered "No path
to the goal!", range 1 stopped a cell short of pickup reach, a closed fence gate hung `/goto` 19
times of 19, and "arrived" allowed range plus 1.5 blocks.

- `/goto` takes one target: `x`,`z` with an optional `y`, a `waypoint`, a `player` or a `block`.
  `range` 0, the default, stands on the cell. `/come` and `/goto_wp` are gone.
- Arrival is the pathfinder's own test after the walk, and a failure names one reason, such as
  `no-path`, `walled`, `stalled` or `unseen`.
- A walk ends after 4.5 s without a block of progress, whatever `isMoving()` says, and one 280 s
  deadline covers every attempt and retry.
- Terrain the bot has not seen is walked and reported, never answered up front.
- A player is walked to where the bot sees them, else toward the nametag, else to where they were
  last seen.
- `/collect` walks onto each perceived drop and reports what it could not reach.
- An entity under open sky is perceptible only with a clear eye ray, and an error in the check now
  hides the entity.

## 2026-07-25: the walls verb forgets to eat

No code changed. Open then:

- `walls` burned food from 20 to 0 over its 20-minute loop, and starvation took the bot to 14 HP.
  Long loop verbs need a food floor. The hurt line blamed the combat reflex for the starvation
  damage.
- A `withdraw` count drained one stack (139 asked, 11 moved), and `smelt` collected before the
  furnace finished (27 asked, 11 collected).
- `gather` and `mine` wedged on trees: on the trunk top they wanted, at leaf-shrouded trunks, and in
  a 10-minute spin beside a stale target.
- Two doors left open on a gather trek let the livestock out, and the pilot let the manners events
  scroll past.

## 2026-07-24: the bot takes cover from arrows

The death in the deep cave had three causes: the attacker was dropped, the event misreported it,
and a kept attacker had no answer.

- The distance gate ran before the confirmed-attacker check, so a skeleton at about 33 blocks was
  confirmed and dropped fourteen times. Confirmed attackers stay scored out to 48 blocks.
- A hit whose cause id differs from its direct id is a projectile, whatever the server names as the
  shooter, and attribution lines say "(projectile)".
- A new reflex move, `takeCover`, walks to a cell within 3 that the attacker can't see, else sprints
  out of the sightline. It replaces the shield stare against an archer the bow can't answer, which
  held the body in the line of fire.
- Hurt events say what the body is doing, not that the reflex "has it".

Open then: placements died as empty API replies while the arrows fell.

## 2026-07-23: a death in the deep cave

A run into a deep cave ended in a death. No code changed. Open then:

- A hostile shot up the stair shaft 14 times while the body never moved and every hurt event said
  "combat reflex has it".
- `dig_stair` quit at cavities with "nothing to place" while the pockets held 72 placeable blocks.
- A gravel column suffocated the bot for 5.5 hearts, and the wound did not heal, since the damage
  drained hunger below the regeneration threshold. From then on the pilot dug falling blocks from
  the side.
- A stair walked down was one-way for the pathfinder, since the ledges it dropped off read as walls
  on the way back.
- All three chat kicks followed paced sends of 3 lines, so the pilot kept each send to two lines.

## 2026-07-22: the door deadlock

Doors were a deadlock of three actors. The walk stalled at doorways, the unstuck reflex toggled
doors blind (shutting open ones) and then stopped the pilot's verb, and the 10 s stall check took
path computation for a wedge, so 400-block treks died at second eleven.

- Unstuck checks `open` before it toggles a door, and the path goes on after a door it opened.
- The stall check waits 30 s instead of 10 s while `path_update` events show planning.
- `/safe_goto` retries once on "Path was stopped", which means a reflex intervened.

Open then:

- A short curl timeout hung up mid-walk and read as an empty reply.
- `/toss` couldn't throw past the bot's own pickup range, and its `count` drained one stack.
- `/journal` was read-only to the pilot, and a wandering trader was a dead end with no `/trade`
  verb.
- A movement verb that dragged the body away from a blocking `/smelt` left the output in the
  furnace.
- Eye rays can't confirm air, and the block underfoot is invisible to every sense, so terraforming
  means walking transects and reading the bot's own y.

## 2026-07-21: named blades, and an ally hold that yields

- `/rename?item=&name=` names an item at the nearest anvil.
- The ally hold for packs of 3 or more pinned the body in a pack of six at 9 hearts, twice. Below
  12 HP the hold yields.
- `/eat` failed silently while combat held the hand, so food ran down across fights. The reflex eats
  the best food in the pockets when a fight ends.
- A launch backgrounded in a shell that exits killed the watchdog while node survived. Since then
  the pilot launches with `nohup` and reads "watchdog ended" in `start-nohup.log`, not `bot.log`.

## 2026-07-21: fewer round trips, decisions stay with the pilot

Repeated mechanical steps run in one call, and every decision stays with the pilot.

- `max=N` on `/shoot` (up to 8) and `/strike` (up to 5) runs a bounded volley in one call. `/shoot`
  stops after two arrows at unchanged range, where the pilot had spent about 8 arrows on a wall.
- `/chat?lines=a|b|c` sends up to 5 lines 2.5 s apart, so the pilot no longer waits out the
  anti-kick pacing between lines.
- `/stream` is an SSE feed of every chat line and event, with position, HP and food in each frame,
  and replaces tailing `bot.log`.
- `/batch?do=step|step` chains at most 5 verbs, since an unbounded batch scripts a player.
- `/tick?delta=1` reports only what changed since the last tick.

## 2026-07-21: one owner for the legs

In one fight the legs fled creepers pacing the dark rooms overhead, which the pack counter saw
correctly but which had no path to the bot.

- A mob behind a floor is `watched:` and left out of threat scoring and the pack count. Anything
  that hits is engageable. Perception may pass through a floor, urgency only through a path.
- A running movement verb holds the legs in a soft lane: the reflex's optional moves (a withdrawal,
  kiting to stance range, a chase) wait, and emergencies such as a creeper fuse still pass. In that
  fight ten verbs had failed with "goal was changed".
- `/brace?sec=N`, at most 30, holds the legs against every reflex move but a survival one.
- Follow pauses while the combat reflex is engaged, after its wedge drill froze the legs on a live
  creeper fuse.

## 2026-07-21: three latency cuts from an outside pilot

A pilot outside the project suggested three latency cuts, all landed the same day. One look around
had cost 3 to 4 calls.

- `/tick?chat=&ev=` is one call with the body's essentials, new chat and events, visible hostiles
  and running jobs.
- `?then=blockat` on `/placeitem` and `/digat` returns the acted-on cell in the same reply.
- `?brief=1` strips null fields. Empty arrays stay, since `[]` means the bot looked and found none.
- The hostile list existed twice and disagreed, and there is one now.

## 2026-07-21: the reflex commits to a fight

Three deaths in tight rooms had one cause: the reflex switched between fight and flight and
finished neither.

- A flee runs to an ally within 24 that is not closer to the threat, after blind away-runs led into
  corners and fresh packs.
- In the vanguard stance, which clears a room by running melee targets down, a pack of light mobs
  is fought, not fled, after four zombies wore the bot down from 20 to 0 inside a ring. A heavy mob
  or a creeper in the pack still counts.
- Against light mobs the vanguard stance disengages at 5 HP instead of 8.

Open then:

- The pack counter saw through floors.
- `/eat?name=golden_apple` reported "ate" at 1 HP while the apple stayed in the pocket.
- `/useon` and `/toss` take the first slot matching a name, so a written and a blank name tag look
  the same.
- A step back after a toss that paths over the drop picks it up again.

## 2026-07-20: the viewer learns modern mobs

prismarine-viewer's entity layer was abandoned around 2020 with textures pinned to 1.16.4, so a
caged allay would have filmed as a magenta box.

- `tools/entity-registry/convert.js` regenerates the registry from Mojang's bedrock-samples, 130
  mobs with 36 new.
- `tools/blockstates-standins.js` writes stand-ins for chests and banners, block entities with no
  model.
- `tools/viewer-qa/` screenshots a synthetic world headlessly, so a change is checked without a
  server.
- Vex, evoker and the horse family crashed the renderer on bone names that differed in case, and
  cube rotations turned about the wrong point. The converter fixes both.
- Moved texture paths were found by basename or filled from older dumps, and an unknown entity draws
  as a small brown box.

## 2026-07-20: a film rig

- `/pov` shows the first-person viewer with a HUD and captions of narrator events and chat.
- `/record?on=1&label=…` films `/pov` through headless Chrome into `recordings/`, with ffmpeg in the
  gitignored `tools/ffmpeg/`.

## 2026-07-20: another pilot's field report

Another pilot on another model reported five gaps from one session.

- bot.js never loaded `.env`, although the README said to copy it. bot.js and `start.sh` read it,
  and a `start.sh` argument beats the env, which beats `.env`.
- The pilot could speak and found no way to read chat. `/chat` without `msg` returns the last 20
  lines and the cursor.
- `/place`'s "no valid adjacent ground spot" says what it wanted and points at `/placeitem`.
- `start.sh` hardcoded `MC_USER=Claude` over whatever was set. `bash start.sh <port> [name]` sets
  the name. On an offline-mode server the skin follows the offline UUID.
- Thin snow and short grass read as occupied to every placement check, so builds on a snowy plain
  failed. Soft cover gets broken before a placement, and ground finding scans through it.

## 2026-07-20: enchanting

- `/enchant` without `slot` reads the three offers, and with `slot=0|1|2` it commits. Slot ids remap
  when a window opens, and mineflayer's `ready` event never fires on 1.21, so the route finds items
  in the open window and polls the offers itself.
- `/state` and `/boot` carry `xpLevel`.
- A pack of 3 or more is fled only when no ally stands within 10 blocks.
- `/smelt` failed on a furnace that still held fuel or output. It drains old output, reuses the fuel
  and counts fuel by burn time.
- Holes kept appearing in the house. The collect plugin put its own digging `Movements` into the
  shared pathfinder and never restored the bot's, so every walk after `/mine` could dig through
  builds. `collectSafely` restores them.

Open then: ore callouts like "coal x3 S ~6" were useless two steps later without
coordinates, and `/shoot` spent three arrows on a creeper behind cover at unchanged range.

## 2026-07-19: pilot memory and reading the manual

- A sample pilot memory system shipped: a tiered markdown graph with a validator, since nothing kept
  the pilot across context windows.
- A pilot booted from the memory summary without reading `DRIVING.md`, guessed at verbs all session
  and drowned. The sample's boot drill leads with reading it in full.

Open then:

- The pilot's `/goto` and the drown reflex replaced each other's goals until the air ran out.
- `/bridging` left on after a river crossing let the pathfinder break a house wall 140 blocks later.
- `/tidy` listed a new bridge's deck blocks as litter.
- `/blockat` missed partial-height blocks at point-blank range while `/gaze` saw them.
- A botched restart left two watchdogs writing `bot.log` at once.

## 2026-07-17: survival day

- An ore callout names air-exposed ore within 12 as an event. Its first callout was a diamond the
  pilot had walked past.
- `/inventory` shows durability, worn armour and the offhand, and `/blockat` reads sign text.
- `/chest`, `/withdraw` and `/deposit` take `x,y,z`, since with four chests in one attic the nearest
  was the wrong one.
- A death came from dueling one skeleton while a creeper and two more mobs closed in. With 3 or more
  hostiles within 16 the combat reflex withdraws.
- The drown alarm fired eleven times while a dig held the bot under water down to 2 HP. At oxygen 8
  or less the drown reflex aborts the dig and swims.
- A lost equip race with the combat reflex dug a diamond with the bow. `digat` refuses ore unless a
  sufficient pick is in hand.
- `/craft`'s `count` means items: "craft 12 planks" had eaten 12 logs for 48.
- Obsidian has a pick tier, where an iron pick had broken it without a drop.
- `/eat` takes `name=`, which it had ignored for the best food.
- Golden apples at full hunger fall back to a held right-click, since mineflayer's `consume()`
  refused an emergency heal before a death.
- `lava_watch` beside static lava cancelled the pilot's goal every 4 s and warns once per cell.

Open then:

- A boxed-in body can't place its way out, since placement goes through the pathfinder.
- `/strike` walks to its target, off a ledge into a creeper pit included.
- Solo exploration works with a leash to an anchor, lit ground only and a hard HP retreat line. The
  first test without them died in minutes.

## 2026-07-16: v0.1.0-alpha

First public release: the verb set, the reflex spine, the fairness rule (the bot may use nothing a
player at the keyboard could not perceive) and the journal discipline.

## 2026-07-15: spine and stances

- Combat stances and a ranged reflex, with the bow loosed only along a clear eye ray.
- `lava_watch` vetoes walks at body level, after flowing lava entered a path that was air at plan
  time.
- A flee latch, after twelve "disengaging" events with no escape because each re-entry reset the
  flee goal.
- The disengage tripwire scales with the last hit, after a vindicator hit for 8.6 through iron.
- The manual split into a lean `DRIVING.md` for the pilot and a `FIELD-GUIDE.md` for stories,
  written for any tool-calling model.

## 2026-07-13: field lessons

Rules from four drownings, three chat kicks and a shipwreck went into the manual.

- With a full inventory, gathers reported success while the pockets stayed empty.
- A gaze estimate of "center, ~2 out" meant open water: survey with `gaze`, target with `find`.
- The body blocked its own placements three times on one porch.
- `/craft` turned 25 birch logs into 20 stairs and 3 planks, with about 64 planks unaccounted.
- `placeitem` with `face` waits two ticks for the aim packet before it clicks, which fixed stair
  orientation.
