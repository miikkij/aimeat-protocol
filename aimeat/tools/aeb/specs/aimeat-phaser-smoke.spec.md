# A small jump-and-run game

Task: a one-screen 2D platform game played with the keyboard. No sign-in, nothing is saved. No
picture or sound files: the game draws its own ground, coins and hero. English texts. It must work
at 1280 pixels wide.

The page has:

- The game, drawn on a canvas of 960 by 540 game units, scaled to fit the page.
- An element with id `jumps` that shows a whole number and nothing else: how many times the hero
  has jumped. `0` when the page opens.
- An element with id `coins`: how many coins the hero has collected, `0` at the start.

The level is one screen: a floor across the whole width, three platforms, five coins and a goal
flag. The hero starts on the floor at the left. The game starts at once in the level, with no
title screen and no button to press first.

The left and right arrow keys move the hero. The Space key makes the hero jump when it stands on
something; each jump adds one to `jumps`, also when the key is held for a moment. Touching a coin
adds one to `coins`. Reaching the flag shows "Level complete" in the game.

Pass = the game's canvas is on the page inside the frame the node's game base makes, the game
engine came from this node, `jumps` starts at 0, and holding the Space key for a moment makes it
go up.
