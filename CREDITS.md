# Credits and Asset Attribution

This file tracks third-party software and assets used by GMod Mini Browser Edition. It is maintained as an attribution and license audit; an entry does not imply endorsement by its creator.

## Confirmed software used

### Three.js
- **Project:** Three.js
- **Authors:** Three.js contributors
- **Source:** https://github.com/mrdoob/three.js
- **Version used by the game:** 0.160.0 (loaded from jsDelivr)
- **License:** MIT
- **Use:** 3D rendering and scene engine.
- **Notice:** See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Source Engine Model Loader
- **Project:** source-engine-model-loader
- **Author:** Garrett Johnson (GitHub: gkjohnson)
- **Source:** https://github.com/gkjohnson/source-engine-model-loader
- **License:** MIT
- **Use:** Base code for the vendored Source model loader components under `src/vendor/source-engine/`. Project-side changes and compatibility work are maintained in this repository.
- **Notice:** See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Fengari
- **Project:** Fengari / fengari-web
- **Authors:** Benoit Giannangeli and Daurnimator; Lua copyright is held by Lua.org, PUC-Rio.
- **Source:** https://github.com/fengari-lua/fengari
- **Browser bundle version used:** fengari-web 0.1.4 (loaded from jsDelivr)
- **License:** MIT
- **Use:** Lua virtual machine used by the restricted addon SWEP runtime.
- **Notice:** See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Reference reviewed, not currently included as copied code

### Th13teen's Weapon Glow
- **Creator:** Thirteen (GitHub: `thirteen-io`)
- **Project:** Th13teen's Weapon Glow
- **Source:** https://github.com/thirteen-io/GMod-Weapon-Glow
- **Use:** Credit for the original Garry's Mod weapon-glow addon and the reference concept reviewed while developing the game's Gravity Gun glow. The browser game's glow is an independent Three.js implementation; the addon's Lua source is not copied into the game.
- **License:** No license file or redistribution grant was identified in the reviewed repository. This entry is attribution for the reference/concept only; it does not claim permission to copy or redistribute the original addon or its code.


### Gmad for Android
- **Project:** Gmad for Android
- **Author:** boo271
- **Source:** https://github.com/boo271/Gmad-for-android
- **Reviewed revision:** `d4ccd3bb2f7478327040c3780d4ad7b36306134f`
- **Project license:** MIT
- **Status:** Its source was reviewed as a technical reference for GMAD parsing, archive extraction, and VPK handling while developing this project's own addon-import workflow. No Gmad source code is currently recorded as copied into this game. If code is adapted or copied later, this entry must be changed to “used,” the required copyright/license notice must be preserved, and any applicable third-party notices from Gmad must be reviewed.
- **Source license:** https://github.com/boo271/Gmad-for-android/blob/d4ccd3bb2f7478327040c3780d4ad7b36306134f/LICENSE
- **Upstream notice:** https://github.com/boo271/Gmad-for-android/blob/d4ccd3bb2f7478327040c3780d4ad7b36306134f/NOTICE

## Game assets — creator and license audit still required

The following repository assets exist, but their original creators, source pages, and redistribution permissions have not yet been independently verified. They are **not** being declared original or freely licensed by this credits file.

- `public/models/character.glb`
- `public/models/character_rigged.glb`
- `public/models/v_superphyscannon.glb`
- `public/models/w_superphysics.glb`
- `public/maps/flatgrass_visual.glb`
- `public/maps/flatgrass_collision.glb`
- `public/animations/HL2DM_Idle_Gravgun.smd`
- `public/run-icon.png`
- `public/health-icon.svg`

The project also references Garry's Mod animation source files from:
https://github.com/robotboy655/gmod-animations

The repository describes these as exported Garry's Mod animation source files, but a clear license/redistribution grant has not yet been verified. Do not assume that attribution alone grants permission to redistribute them.

For every asset above, record the creator, exact source URL, license, and any required attribution before distributing the asset publicly. If the creator or license cannot be established, replace the asset with an original or clearly licensed alternative, or obtain permission.

## Project-created work

Original game code and original assets created specifically for this project should be identified as project work only after their authorship is confirmed. User-supplied files are not automatically assumed to be user-created or openly licensed.

## Rights-holder contact and removal requests

GMod Mini Browser Edition is an independent, unofficial fan project. It is not affiliated with, endorsed by, or sponsored by Garry's Mod, Facepunch Studios, Valve, or any other third-party rights holder.

We respect the rights of creators, developers, publishers, employees, and other rights holders. If a person or organization with relevant rights or authority contacts the project and asks us to remove, disable, or stop distributing material or to shut down the project, we will take the request seriously, review it promptly, and cooperate in good faith. Where appropriate, we will remove or disable the identified material or stop distribution while the issue is addressed.

For a rights-related request, please contact the project owner through the contact options on the GitHub repository page:
https://github.com/thamer2382722-rgb/-GMod-Mini-Browser-Edition.0.2

This statement is a good-faith project policy. It is not a waiver of anyone's rights, a promise that all included material is authorized, or a substitute for obtaining licenses and permissions. Nothing in this project or its credits grants permission to use third-party names, trademarks, code, or assets.

## Updating this file

Whenever a dependency or asset is added, modified, or removed:
1. Identify its exact upstream project and version/revision.
2. Read the license and any NOTICE or attribution files.
3. Add the creator, source, license, and how it is used here.
4. Preserve required license text in `THIRD_PARTY_NOTICES.md` or the relevant accompanying file.
5. Mark unknown provenance honestly; never guess a creator or license.
6. Review any rights-holder request promptly and document the action taken.
