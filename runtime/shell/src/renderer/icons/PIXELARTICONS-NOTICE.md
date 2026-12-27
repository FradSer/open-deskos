# Pixelarticons Notice

The pixel-style icon path data in `src/renderer/icons/pixelarticons.js` is
taken from the [Pixelarticons](https://github.com/halfmage/pixelarticons)
collection by Gerrit Halfmann, used for the Pixel theme's `svg[data-tabler]`
icon swap (see `src/renderer/core/icons.js`).

Pixelarticons is used under the MIT License:

> MIT License
>
> Copyright (c) 2019 Gerrit Halfmann
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

Replacements applied in the shell (free set, 24x24 grid):

| Shell icon (`data-tabler`) | Pixelarticons icon |
| --- | --- |
| ai-scan replacement for `user-scan` | ai-scan |
| `arrow-up` | arrow-up |
| `arrow-down` | arrow-down |
| `camera` | camera |
| `compass` | compass |
| `microphone` | mic |
| `player-stop` | stop |
| `edit` | pencil |
| `chevron-down` | chevron-down |
| `chevron-left` | chevron-left |
| `file-code` | code |
| `server` | server |
| `folder` | folder |
| `leaf` | leaf |
| `message` | message |
| `refresh` | refresh |
| `settings` | settings-2 |
| `mood-smile` | smile |
| `user-off` | user-x |
| `wifi` | wifi |
| `wifi-off` | wifi + block diagonal (see below) |

| `weather-sun` | sun |
| `weather-cloud` | cloud |
| `weather-rain` | cloud + drops (see below) |
| `weather-snow` | snowflake |
| `weather-thunder` | zap |
| `weather-unavailable` | square-alert |

Every `weather-*` entry above is upstream artwork except `weather-rain`, which pixelarticons
has no icon for: it is the upstream `cloud` artwork with three 2x3 drops appended below it,
drawn in the same 2-unit rhythm and the same `-off`-style composition route `wifi-off` takes.
No upstream path is otherwise modified.

`user-scan` and `wifi-off` have no upstream pixel name. `user-scan` uses the
upstream `ai-scan` artwork. `wifi-off` composes the upstream `wifi` artwork with
a 2x2 block diagonal in the same `-off` idiom pixelarticons uses for `mic-off`
and `eye-off`; no other pixel path in this file is modified.

Home briefing mappings use unmodified upstream SVG paths.

| Shell icon | Pixelarticons icon |
| --- | --- |
| `calendar` | `calendar` |
| `mail` | `mail` |
| `checkbox` | `checkbox-on` |
| `chart-line` | `chart-line` |
| `gauge` | `speed-medium` |
| `apps` | `layout` |
| `info-circle` | `circle-info` |

Source: [Pixelarticons commit](https://github.com/halfmage/pixelarticons/tree/c9ecc2da61afde85dbe539025e3d931c6152ad75/svg).
