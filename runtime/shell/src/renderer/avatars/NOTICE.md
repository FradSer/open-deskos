# Onee avatar

Stéphane Montlouis-Calixte created Onee and its behavior library in [Bible Strong Avatar Lab](https://github.com/smontlouis/bible-strong-avatar-lab).
The [AGPL-3.0-only license](LICENSE-AGPL-3.0.txt) applies to the original assets from commit `79fe9ba06e4874b11394b8e8a3f2c493c9d197ba`.

The definition uses the upstream `createAvatarDefinition` mapping and Onee eye defaults.
Geometry, colors, expressions, and base animation timing are retained.
Two finite reactions select original expressions and use shorter interaction timing.
The original Studio project is `src/features/studio/defaultStudioDocument.json` at that commit.

The build uses `@bible-strong/avatar-core` to validate the definition and prepare the expressions.
The local SDK bundle contains the geometry renderer and its MIT license.
The Shell uses the same geometry for the static image and the animated poses.
