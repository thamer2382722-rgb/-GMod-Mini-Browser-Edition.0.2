// Minimal r160-compatible VMT reader for SourceModelLoader.
// VTF texture decoding is intentionally left to the hidden addon fallback.
import { MeshPhongMaterial } from 'three';
const VMTLoader = function ( manager ) { this.manager = manager; };
VMTLoader.prototype = {
  constructor: VMTLoader,
  load: function ( url, onLoad ) {
    const material = new MeshPhongMaterial({ color: 0xb8b8b8 });
    if (onLoad) onLoad(material);
    return material;
  }
};
export { VMTLoader };
