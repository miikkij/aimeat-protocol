# aimeat-phaser checklist

1. Publish the app. Expected: the node publishes it with no refusal.
2. Open the page with the browser console open. Expected: no console error from the app.
3. Read the page source and the network panel. Expected: the page loads `/v1/libs/aimeat-phaser.js` from this node, the game engine comes from this node too, and the page has no script tag for the engine of its own.
4. Look at the page. Expected: the level shows at once: a floor, three platforms, five coins, a flag and the hero on the floor at the left. The jump counter and the coin counter show 0.
5. Hold the right arrow key. Expected: the hero walks to the right and stops at an edge of the screen.
6. Press Space. Expected: the hero jumps and lands again, and the jump counter shows 1.
7. Jump onto a platform and touch a coin. Expected: the coin goes away and the coin counter goes up by one.
8. Walk to the flag. Expected: the game shows "Level complete".
9. Make the browser window narrower and wider. Expected: the game keeps its shape and stays sharp, and nothing is cut off.
