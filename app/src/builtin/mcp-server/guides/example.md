<!--
summary: A small 1v1 layout from an empty map, call by call, with what each stage answers.

Sources of the example guide: our own layout. Its calls run in workbench/meleeexample.game.test.ts on the game's own
data (Warcraft III 3.0.1), which is where the answers quoted here come from; guides.test.ts checks their arguments.
-->

# A small melee layout, call by call

This is a skeleton to learn the order from, not a map to copy: a river between two bases, two fords, one natural
and four camps for each player (the natural's guards among them). Change the idea, the shape and the numbers for your own map. It starts from new_map
with tileset L and the default size (96 x 96 tiles, 84 x 84 playable, middle at 0, 0). Every line is a tool's name and its
arguments. One half is planned; mirror makes the other.

## 1. The ground, before anything stands on it

Gentle hills first, the same on both halves. Then the river, and its order matters: flatten a shelf along it, lower the bed
inside the shelf, and only then let the water in, below the shelf (24 under a shelf at 48). The banks lie above the surface everywhere, so
the shore follows the ground instead of ending in square steps.

```json
["sculpt_terrain", {"mode":"noise","amount":40,"scale":8,"seed":1,"symmetric":true}]
["sculpt_terrain", {"mode":"flatten","amount":48,"hardEdge":true,"shape":"path","points":[[-6100,6100],[-3000,3300],[-1200,900],[1200,-900],[3000,-3300],[6100,-6100]],"width":2300}]
["sculpt_terrain", {"mode":"lower","amount":160,"shape":"path","points":[[-6100,6100],[-3000,3300],[-1200,900],[1200,-900],[3000,-3300],[6100,-6100]],"width":1500}]
["set_water", {"mode":"spread","surface":24,"points":[[-6100,6100],[-3000,3300],[-1200,900],[1200,-900],[3000,-3300],[6100,-6100]],"width":1900}]
["set_water", {"mode":"ford","points":[[-2300,1200],[-1300,2200]],"width":640,"mirror":true}]
```

set_water answers surface 24 and no lowBank: no bank to repair. The points run through the middle of the map, so the river is its own twin and needs
no mirror; the ford does.

## 2. Starts and mines, then the first test

new_map has put one start location in already: remove_objects takes it away (kind units, ids sloc), and set_player makes
player 2. The mine stands 771 from its start.

```json
["place_objects", {"kind":"units","objects":[
  {"id":"sloc","x":-3840,"y":-3840,"player":1},
  {"id":"sloc","x":3840,"y":3840,"player":2}]}]
["place_objects", {"kind":"units","mirror":true,"objects":[
  {"id":"ngol","x":-4416,"y":-4352,"player":28,"gold":12500},
  {"id":"ngol","x":-4288,"y":1024,"player":28,"gold":12500}]}]
["check_path", {"from":[-3840,-3840],"to":[3840,3840]}]
```

The way between the bases is 12,698 long, over the fords, and nowhere under 512 wide. A blocked way is cheap to find now, and dear after the
forest is planted.

## 3. Reserve what stays open, plant the rest

Base, natural, road, an open field and a clearing for each camp. Everything else becomes forest in one call, with ways
between the reserved places.

```json
["reserve_area", {"name":"Base","left":-4440,"bottom":-4400,"right":-3280,"top":-3280,"mirror":true}]
["reserve_area", {"name":"Natural","left":-4800,"bottom":300,"right":-3300,"top":1800,"mirror":true}]
["reserve_area", {"name":"Road","points":[[-3400,-3200],[-3000,-1200],[-2300,400],[-900,2600]],"width":1000,"mirror":true}]
["reserve_area", {"name":"Field","left":-2400,"bottom":-3200,"right":-200,"top":-1700,"mirror":true}]
["reserve_area", {"name":"Camp A","left":-1450,"bottom":-4950,"right":-700,"top":-4150,"mirror":true}]
["reserve_area", {"name":"Camp B","left":900,"bottom":-4900,"right":1800,"top":-4000,"mirror":true}]
["reserve_area", {"name":"Camp C","left":-5100,"bottom":-1700,"right":-4200,"top":-800,"mirror":true}]
["fill_forest", {"ids":["LTlt"],"mirror":true,"ways":512,"seed":1}]
```

About 3,400 trees, and look at map_layout here: walls with ways through them, no tree islands. The base's box is small on purpose, so
the nearest tree is 580 from the start and 47 stand within 1,000.

## 4. The road

```json
["paint_path", {"tile":"Lgrs","points":[[-3400,-3200],[-3000,-1200],[-2300,400],[-900,2600]],"width":384,"mirror":true,"seed":1}]
```

A real map gets several tiles in layers here: see the terrain guide.

## 5. Camps, each in its clearing

Mine guards without camp, all others with it, and the drop on the strongest creep.

```json
["place_objects", {"kind":"units","mirror":true,"objects":[
  {"id":"ngns","x":-4160,"y":640,"player":25},
  {"id":"ngnw","x":-3904,"y":704,"player":25},
  {"id":"ngnv","x":-3840,"y":960,"player":25,"drops":[{"level":2,"kind":"permanent"}]},
  {"id":"ngnb","x":-1120,"y":-4600,"player":25,"camp":true},
  {"id":"ngns","x":-1000,"y":-4500,"player":25,"camp":true},
  {"id":"ngnw","x":-1120,"y":-4400,"player":25,"camp":true,"drops":[{"level":2,"kind":"charged"}]},
  {"id":"nogr","x":1250,"y":-4500,"player":25,"camp":true},
  {"id":"nogr","x":1450,"y":-4500,"player":25,"camp":true},
  {"id":"nomg","x":1350,"y":-4350,"player":25,"camp":true,"drops":[{"level":1,"kind":"powerup"},{"level":2,"kind":"permanent"}]},
  {"id":"nftr","x":-4750,"y":-1250,"player":25,"camp":true},
  {"id":"nftr","x":-4600,"y":-1150,"player":25,"camp":true},
  {"id":"nftb","x":-4600,"y":-1350,"player":25,"camp":true,"drops":[{"level":1,"kind":"permanent"}]}]}]
```

## 6. Check, and read the answers

```json
["check_path", {"from":[-3840,-3840],"to":[3840,3840]}]
["check_path", {"from":[-3840,-3840],"to":[-4144,880]}]
["check_melee", {"summary":"findings"}]
["fairness_report", {}]
```

- check_path: 12,698 from base to base, and 5,038 to the natural's mine. A mine blocks its own middle, so the end is the free place beside it that
  check_path offers as nearestFree.
- check_melee: no errors, one warning: 8 camps for 2 starts, where ladder maps have 9 or 10 each. Its comparison also says
  what a skeleton lacks: too much forest (43% of the map can be walked on, the usual is 51 to 63%), no camp above level 11, no second expansion.
- fairness_report: nothing differs between the starts.

So the next steps are named by the checks, not guessed: open more ground (larger reserved places), add camps with
find_spots, one of them red and far away, a second expansion and the shops. Then decoration, then the same checks again.
