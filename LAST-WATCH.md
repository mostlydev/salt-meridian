# The Last Watch

Two damaged armoured divisions begin beside Station Rook. Merge them on the first turn for a full-strength division next round, or keep both to cover two approaches. The coast has no reinforcements.

## Balance risk in the aircraft rules

The scenario passes the original three-policy check. A separate test on fresh seeds exposed a strong fourth strategy. The Titan spends at most its first two actions on aircraft it can destroy, reserves at least three actions for movement, and prioritizes duels and site interactions. This policy won **261 of 330 games (79.1%)**. Test it with people before treating this scenario as balanced.

| Titan policy | Wins in 330 games | Win rate |
|---|---:|---:|
| Ignore human units | 140 | 42.4% |
| Mix movement with swats | 139 | 42.1% |
| Swat every available target | 177 | 53.6% |
| Intercept vulnerable aircraft | 261 | 79.1% |

All four policies played the same 30 seeds per deal, starting at 1001. See the [per-deal results](last-watch.interception.json) and [original benchmark](last-watch.balance.json). The strongest policy varies with the map.

## How to reproduce both checks

```sh
node src/cli.ts check scenarios/last-watch.json
node src/cli.ts simulate scenarios/last-watch.json --matches 402 --seed 42 --workers 2
node src/balance/compare.ts scenarios/last-watch.json 30 1001
```

The eleven deals have equal weight. Each played 134 seeds for each of the three standard Titan policies. These seeds also informed tuning. The numbers are a regression baseline, and an independent check with people is still needed.

The Titan won **46.1%** of 4,422 games. Rates by policy were ignore 40.2%, mixed 42.9%, swat 55.2%. The clock accounted for 5.4% of Alliance victories.

The scenario checker warns that an uncontested hunt takes eight rounds, draining the reactors takes nine, and silencing the wards takes eleven. Reaching the second town announces the refuge. Draining the second reactor costs the Titan one action per subsequent round. Check the played outcomes separately from those route estimates.

## Secret combinations

Contains spoilers for all four players.

| Deal | Titan | Humans | Flyer | Burrower | Titan wins |
|---|---|---|---|---|---:|
| tide1 | A city struck silent | Glass needle | The long return | Hunger tide | 54.2% |
| tide2 | A city struck silent | Glass needle | The long return | The long return | 45.5% |
| tide3 | A city struck silent | Echo net | The long return | The sleeping bells | 43.3% |
| tide4 | A city struck silent | Keep the lights on | The sleeping bells | The sleeping bells | 43.3% |
| tide5 | A city struck silent | Keep the lights on | The sleeping bells | Hunger tide | 38.8% |
| tide6 | Three hearts | Echo net | The sleeping bells | Hunger tide | 45.5% |
| tide7 | Three hearts | Keep the lights on | Hunger tide | The long return | 41.0% |
| tide8 | The keeper of echoes | Glass needle | Hunger tide | The sleeping bells | 38.3% |
| tide9 | The keeper of echoes | Glass needle | The long return | Hunger tide | 36.3% |
| tide10 | The keeper of echoes | Keep the lights on | The sleeping bells | Hunger tide | 62.2% |
| tide11 | The keeper of echoes | Keep the lights on | The sleeping bells | The long return | 58.2% |
