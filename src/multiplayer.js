import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = 'https://blsvfvzzvyowqesxcvda.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Ol8xW3aYcCj3IkhZeWRrKQ_mT_o0cYE';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false
  },
  realtime: {
    params: { eventsPerSecond: 20 }
  }
});

const clientId = globalThis.crypto?.randomUUID?.() ||
  'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36);

let roomChannel = null;
let currentRoomCode = null;
let connectionState = 'disconnected';
let lastSend = 0;
const remotePlayers = new Map();
const listeners = new Set();

function notify() {
  const snapshot = {
    state: connectionState,
    roomCode: currentRoomCode,
    players: [...remotePlayers.values()]
  };
  for (const listener of listeners) listener(snapshot);
}

function normalizeCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = new Uint8Array(6);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.random() * 256;
  for (const byte of bytes) code += chars[byte % chars.length];
  return code;
}

async function leaveRoom() {
  if (roomChannel) {
    const oldChannel = roomChannel;
    roomChannel = null;
    try { await supabase.removeChannel(oldChannel); } catch (error) {
      console.warn('Could not close multiplayer room cleanly:', error);
    }
  }
  currentRoomCode = null;
  remotePlayers.clear();
  connectionState = 'disconnected';
  notify();
}

async function joinRoom(code, displayName = 'Player') {
  const roomCode = normalizeCode(code);
  if (roomCode.length < 4) throw new Error('Enter a valid room code (at least 4 characters).');

  await leaveRoom();
  connectionState = 'connecting';
  currentRoomCode = roomCode;
  notify();

  const channel = supabase.channel('gmod-room-' + roomCode, {
    config: {
      broadcast: { self: false, ack: true },
      presence: { key: clientId }
    }
  });
  roomChannel = channel;

  channel.on('presence', { event: 'sync' }, () => {
    const state = channel.presenceState();
    const seen = new Set();
    for (const [key, entries] of Object.entries(state)) {
      if (key === clientId) continue;
      const entry = entries?.[entries.length - 1];
      if (!entry) continue;
      seen.add(key);
      const old = remotePlayers.get(key) || { id: key, name: 'Player', x: 0, y: 0, z: 0, yaw: 0 };
      remotePlayers.set(key, { ...old, name: entry.name || 'Player' });
    }
    for (const key of remotePlayers.keys()) if (!seen.has(key)) remotePlayers.delete(key);
    notify();
  });

  channel.on('broadcast', { event: 'player-state' }, ({ payload }) => {
    if (!payload || payload.id === clientId) return;
    remotePlayers.set(payload.id, {
      id: payload.id,
      name: String(payload.name || 'Player').slice(0, 20),
      x: Number(payload.x) || 0,
      y: Number(payload.y) || 0,
      z: Number(payload.z) || 0,
      yaw: Number(payload.yaw) || 0
    });
    notify();
  });

  await new Promise((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Connection timed out. Check your internet and Supabase Realtime settings.'));
    }, 12000);

    channel.subscribe(async status => {
      if (status === 'SUBSCRIBED' && !settled) {
        settled = true;
        clearTimeout(timeout);
        connectionState = 'connected';
        try {
          await channel.track({
            id: clientId,
            name: String(displayName || 'Player').slice(0, 20),
            joinedAt: new Date().toISOString()
          });
        } catch (error) {
          console.warn('Presence tracking failed:', error);
        }
        notify();
        resolve();
      } else if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') && !settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error('Supabase Realtime could not connect (' + status + ').'));
      }
    });
  }).catch(async error => {
    await leaveRoom();
    throw error;
  });

  return { roomCode, clientId };
}

export const multiplayer = {
  onChange(listener) {
    listeners.add(listener);
    listener({ state: connectionState, roomCode: currentRoomCode, players: [...remotePlayers.values()] });
    return () => listeners.delete(listener);
  },
  async createPrivateRoom(displayName) {
    const code = makeRoomCode();
    await joinRoom(code, displayName);
    return code;
  },
  async joinPrivateRoom(code, displayName) {
    return joinRoom(code, displayName);
  },
  async leaveRoom,
  get state() { return connectionState; },
  get roomCode() { return currentRoomCode; },
  get players() { return [...remotePlayers.values()]; },
  updatePlayer(position, yaw, displayName = 'Player', force = false) {
    if (!roomChannel || connectionState !== 'connected') return;
    const now = performance.now();
    if (!force && now - lastSend < 80) return;
    lastSend = now;
    roomChannel.send({
      type: 'broadcast',
      event: 'player-state',
      payload: {
        id: clientId,
        name: String(displayName || 'Player').slice(0, 20),
        x: Number(position.x) || 0,
        y: Number(position.y) || 0,
        z: Number(position.z) || 0,
        yaw: Number(yaw) || 0
      }
    }).catch(error => console.warn('Player update failed:', error));
  }
};
