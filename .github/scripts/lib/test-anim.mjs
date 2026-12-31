// Runs in the page: .ani blocks and shared ($includemodel) bone mapping, on a generated one-bone MDL.
export async function checkAnimations() {
  const { buildClips } = await import(new URL('./src/source-mdl-anim.js', document.baseURI).href);
  const mdl = new ArrayBuffer(1024), ani = new ArrayBuffer(64), d = new DataView(mdl), a = new DataView(ani);
  const int = (at, v) => d.setInt32(at, v, true), text = (at, s) => new Uint8Array(mdl).set([...s].map((c) => c.charCodeAt(0)), at);
  int(156, 1); int(160, 400); int(400, 216); text(616, 'Root');           // one bone at 400, its name at 616
  int(188, 1); int(192, 640); int(644, 212); int(648, 217); int(700, 100); // one sequence; label, activity, anim index
  text(852, 'walk\0ACT_WALK');
  int(184, 880); d.setFloat32(888, 30, true); int(896, 2);                  // anim desc: fps, frames
  int(932, 1); int(936, 0);                                                 // animblock 1, offset 0
  int(352, 2); int(356, 1000); int(1008, 16);                               // block 1 starts at byte 16 of the .ani
  new Uint8Array(ani).set([0, 1, 0, 0], 16);                                // bone 0, raw position
  [0x4200, 0x4400, 0x4500].forEach((half, i) => a.setUint16(20 + i * 2, half, true)); // 3, 4, 5
  const other = { name: 'spine', uuid: 'a' }, root = { name: 'ROOT', uuid: 'b' };
  const clip = buildClips(mdl, [other, root], { ani, match: true }).get('walk');
  const values = clip && Array.from(clip.clip.tracks.find((t) => t.name === 'b.position')?.values || []);
  return { activity: clip?.activity, values, tracks: clip?.clip.tracks.length };
}
