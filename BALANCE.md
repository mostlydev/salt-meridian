# Measuring a scenario

Use Node 24 and install dependencies with `npm ci`. The commands below read the same scenario file as the browser. They print JSON to stdout. Replace the file with a single dash to read standard input.

```sh
npm run -s kaiju -- check scenarios/eleventh-bell.json
npm run -s kaiju -- simulate scenarios/eleventh-bell.json --seed 401 --matches 30 --workers 1
npm run -s kaiju -- tune scenarios/eleventh-bell.json --steps 2 --batch 2 --matches 9 --final 30 --workers 1
```

Each deal gets equal numbers of ignore, mixed and swat matches, rounding the requested count per deal up to a multiple of three. The seed chooses the start of a repeatable series shared across policies. The CLI uses at most three workers. Set workers to one while playing. A small sample is for diagnosis only. Use at least 400 matches per deal for the configured bot checks. A full run can take several minutes.

A zero exit status means the scenario passed. Status 1 indicates either structural rejection or a measured report with `ok: false`. Inspect `conclusive`, `problems`, `byDeal`, `byStyle`, and `timeoutShareOfAllianceWins`. Status 2 indicates a usage or execution error. A useful tuning run can return 1. It reports the proposed scenario separately in `scenario`, compares levers in `changes`, and evaluates the proposal on unused seeds in `report`. It never overwrites the input. The final sample defaults to 400 per deal.

Read the rates as bot diagnostics. The styles share seeds and can produce correlated outcomes, so the reported Wilson intervals are approximate. Check individual deals even when the overall number looks even. Repeat with people to assess bluffing, deduction and fun.

## Writing scenarios with Claude

```sh
npm run -s kaiju -- generate --seed 7 --theme "a drowned railway" > scenarios/drowned-railway.json
```

The board comes from the random assembler. Claude writes the story, secret paths, events and lever changes, and our code deals the paths so that the monsters keep out of each other's sight. Problems from the checker go back to Claude until a draft passes or the attempts run out. Add `--matches 30` to play each valid draft and send back measured problems too. That sample is only for guidance, so finish with `simulate` or `tune`.

Progress goes to stderr and the scenario to stdout. Status 1 means the last draft was not accepted; if a scenario was still printed, it passed the checker but not the balance targets. The command needs Claude API credentials, and every draft is billed. People still have to judge whether the monsters and names are original.

## What does a swat cost?

Run `node src/balance/compare.ts scenarios/formations.json 30 1001` to play all deals on the same 30 seeds per policy, starting at seed 1001. The additional interception policy spends at most the first two actions of a turn on vulnerable aircraft, reserves at least three actions for movement, and prioritizes monster fights and site actions. It sees the same contacts as the Titan player.

This comparison is a separate diagnostic. The three standard policies and the acceptance thresholds stay fixed. A difference between interception and constant swatting measures the effect of choosing targets and limiting costs together. It cannot isolate the value of either change on its own.
