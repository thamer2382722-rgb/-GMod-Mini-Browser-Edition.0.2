// Map queries without testing every triangle: a flat XZ grid for collision rays,
// and map meshes split into pieces so the camera can skip what it cannot see.
import * as THREE from 'three';

const CELL = 8;

/** cast(ray, far) returns the hits on the meshes, nearest first, with world-space normals. */
export function createRayGrid(meshes) {
  const cells = new Map();
  for (const mesh of meshes) {
    mesh.updateMatrixWorld(true);
    const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
    const count = index ? index.count : position.count;
    for (let i = 0; i < count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3()
        .fromBufferAttribute(position, index ? index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld));
      const triangle = { a, b, c, normal: new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3()) };
      for (let x = Math.floor(Math.min(a.x, b.x, c.x) / CELL); x <= Math.floor(Math.max(a.x, b.x, c.x) / CELL); x++) {
        for (let z = Math.floor(Math.min(a.z, b.z, c.z) / CELL); z <= Math.floor(Math.max(a.z, b.z, c.z) / CELL); z++) {
          const key = x + ',' + z;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(triangle);
        }
      }
    }
  }

  const point = new THREE.Vector3();
  // shortcut: visits every cell under the ray's bounding box; fine for the short and
  // vertical rays used here, walk the cells along the ray before casting long ones.
  return function cast(ray, far) {
    const { origin, direction } = ray;
    const reach = (axis) => (direction[axis] ? origin[axis] + direction[axis] * far : origin[axis]);
    const hits = [], seen = new Set();
    for (let x = Math.floor(Math.min(origin.x, reach('x')) / CELL); x <= Math.floor(Math.max(origin.x, reach('x')) / CELL); x++) {
      for (let z = Math.floor(Math.min(origin.z, reach('z')) / CELL); z <= Math.floor(Math.max(origin.z, reach('z')) / CELL); z++) {
        for (const triangle of cells.get(x + ',' + z) || []) {
          if (seen.has(triangle)) continue;
          seen.add(triangle);
          if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, point)) continue;
          const distance = point.distanceTo(origin);
          if (distance <= far) hits.push({ distance, point: point.clone(), normal: triangle.normal });
        }
      }
    }
    return hits.sort((a, b) => a.distance - b.distance);
  };
}

/** Replaces each large mesh with one mesh per `size` metre square, sharing its vertex buffers. */
export function splitForCulling(root, size = 64, minTriangles = 600) {
  root.updateMatrixWorld(true);
  const large = [];
  root.traverse((o) => {
    if (o.isMesh && !o.isSkinnedMesh && !Array.isArray(o.material) && o.geometry.index
      && o.geometry.index.count >= minTriangles * 3 && !o.children.length) large.push(o);
  });
  const v = new THREE.Vector3(), centre = new THREE.Vector3();
  for (const mesh of large) {
    const { attributes, index } = mesh.geometry;
    const groups = new Map();
    for (let i = 0; i < index.count; i += 3) {
      const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      centre.set(0, 0, 0);
      for (const id of ids) centre.add(v.fromBufferAttribute(attributes.position, id).applyMatrix4(mesh.matrixWorld));
      const key = Math.floor(centre.x / 3 / size) + ',' + Math.floor(centre.z / 3 / size);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(...ids);
    }
    if (groups.size < 2) continue;
    for (const ids of groups.values()) {
      const geometry = new THREE.BufferGeometry();
      for (const [name, attribute] of Object.entries(attributes)) geometry.setAttribute(name, attribute);
      geometry.setIndex(ids);
      // Three would measure the whole shared buffer, so measure only this piece.
      geometry.boundingBox = new THREE.Box3();
      for (const id of ids) geometry.boundingBox.expandByPoint(v.fromBufferAttribute(attributes.position, id));
      geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
      const piece = mesh.clone(false);
      piece.geometry = geometry;
      mesh.parent.add(piece);
    }
    mesh.removeFromParent();
  }
}
