# Commanding the last divisions

Choose **Quiet Shelf** in hot-seat setup to try finite forces. Each human counter stands for one formation. The number from 1 to 5 shows its remaining strength. No reinforcements arrive.

## Try this opening

1. Check the satellite map. Find a base within six hexes of a likely approach. Start the tanks moving towards the crossing now. Tanks only get two actions a turn.
2. Wait for the Titan to approach. A tank formation with at least three strength can spend both actions on a **Barrage**. Choose a crossing out of the Titan's hex that ends within one hex of the tanks. Crossing it costs the Titan one extra action. The line expires at the end of the round.
3. Send two full flights together. At range two, each contributes five points of pressure. At range one, each contributes ten. The Titan loses one hex of sight per ten points until the next human turn, up to two hexes, with at least one hex of sight remaining. At 20 pressure, heavy suppression also **blocks Surge** for this round. A lone attack never shrinks sight. Tank and ship fire can contribute too.
4. Before attacking, secretly mark one flight for research. Check the required range on your private card. All attacking flights end their turn exposed. A Titan swat removes three strength up close or two at range two. A direct hit from Surge destroys the formation.
5. On the next human turn, fly home. Each move must bring the flight closer to a surviving airfield or carrier. Landing spends the rest of the turn refuelling. A marked flight with a valid reading banks it on return. Banking prevents marking another flight that turn.
6. After three distinct rounds in which an attacking flight survived the Titan's response, human command learns the title of the Titan's objective. This is independent of weapon research.

## Reading combat results

Ordinary human weapons deal no health damage to the Titan. The two pressure bars show how close the next strike will bring you to suppressing it. The field report records each hit. A targeting bonus takes one HP, and a completed weapon can inflict a much larger wound.

The Flyer and Burrower fight the Titan directly. Move alongside it and spend two actions per hit. Completing a personal upgrade raises the damage. Hover over Attack to see how many HP the next hit will cost. Reducing the Titan to zero wins for the whole alliance.

## Moving a wing to another coast

Carriers start empty in the bundled scenarios. The hull rating measures damage the ship can take. Each carrier supports flights within six hexes. To board, fly a wing onto the carrier’s hex. The wing travels with the ship until you select that wing and move off the deck. A wing returning from an attack must refuel before launching again.

For a distant posting, select an aircraft at an intact base or on deck with at least one action left. Choose **Transfer**, then a different base or carrier. The wing takes extra fuel in place of weapons. It leaves the map for this turn and the next. A transfer ordered in round 1 arrives with full orders in round 3. In transit the wing cannot fight, observe, or hold a site. Research duty, cargo, a return flight or refuelling must finish first.

The flight follows its destination ship. If the destination is lost, the pilot diverts to the nearest surviving airfield or carrier at arrival. If none remain, the wing is lost. Transfers close in the final two rounds.

## Recovering after losses

Use **Merge Division** on two formations of the same kind, in the same or adjacent hexes, with a combined strength of five or less. Both need orders left and must be free of other duties. The selected formation joins the target. The target keeps the survivors and ends its turn. Carriers cannot merge.

## Scenario authors

Set `formations: true` and `levers.squadsPerRound: 0`. Human units start at strength five unless given a lower `strength`. The validator rejects human reinforcements. Omit `formations` to replay the original rules.

```sh
node src/cli.ts assemble --seed 1 --formations > /tmp/quiet-shelf.json
node src/cli.ts check /tmp/quiet-shelf.json
```

Validation checks structure and playability. Use the simulation procedure in [BALANCE.md](BALANCE.md) to evaluate matchups.
