// gravitygun.js
// Garry's Mod-style Gravity Gun gamemode hooks.
// These hooks are a starting point; pickup, punt, beam, and physics behavior
// must be implemented by the browser game's weapon controller.

const SERVER = typeof window === 'undefined';
const GM = globalThis.GM || (globalThis.GM = {});

/**
 * Called before the Gravity Gun punts an entity.
 * Return true to allow the punt.
 */
GM.GravGunPunt = function (ply, ent) {
    return true;
};

/**
 * Called before the Gravity Gun picks up an entity.
 * Return true to allow pickup.
 */
GM.GravGunPickupAllowed = function (ply, ent) {
    return true;
};

if (SERVER) {
    /** Called after an entity has been picked up. */
    GM.GravGunOnPickedUp = function (ply, ent) {};

    /** Called after an entity has been dropped. */
    GM.GravGunOnDropped = function (ply, ent) {};
}

export default GM;
