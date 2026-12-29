# Salt Meridian

[Play Salt Meridian](https://mostlydev.github.io/salt-meridian/)

One Titan has a secret mission. The humans, Flyer and Burrower must stop it before it succeeds. The allies win together, but each has a private objective. Watch where the other players go to work out how you can help.

## Play a first match

Choose **Quiet Shelf**, set the seats to people or bots, and launch. Share one computer and pass it on the handoff screen. Press **Space** when the next player is ready. Refreshing starts over.

- **Titan** — Follow the gold objective. For a search, stand on the town with enough action points left and press **4**.
- **Humans** — Watch the whole map. Coordinate two attacks to cut the Titan’s sight, or send a research flight and bring it home. Heavy suppression disables Surge for a round.
- **Flyer and Burrower** — Complete your own objectives to strengthen your attacks. Both can damage the Titan directly.

Click a unit and a destination to move. **Tab** changes units, **Shift+Enter** ends your turn, and **?** shows all controls. **U** mutes audio and **N** toggles music.

[Formation tactics](FORMATIONS.md) · [The Last Watch](LAST-WATCH.md) · [Balance testing](BALANCE.md)

## Develop

Use Node.js 24 and npm.

```sh
npm ci
npm run web
```

The browser runs the rules, bots, 3D board and audio locally. No account or model key is needed to play. The optional command-line scenario generator can use a model and may incur API charges.

```sh
npm run typecheck
npm test
npm run web:build -- --base ./
npm run -s kaiju -- check scenarios/formations.json
```

GitHub Actions tests each push to `master` and publishes `dist/web` to GitHub Pages on success.

The browser build includes [third-party notices](src/web/public/third-party-notices.txt) for Three.js and Zod.
