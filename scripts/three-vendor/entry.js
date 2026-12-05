// Entry for docs/vendor/three/three.global.min.js (the default, WebGL-only
// bundle) — see README.md. The game is ~1000 classic <script> files that read
// a global THREE, and three.js stopped shipping a global build in r160.
import { publishThree } from './namespace.js';

publishThree();
