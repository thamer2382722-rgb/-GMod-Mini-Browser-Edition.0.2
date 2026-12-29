// Rotating main-menu backgrounds: shuffled, preloaded, crossfaded, and freed in game.
const BACKGROUNDS = [
  'dirtypeso_a_world_of_pure_imagination.png',
  'du_citadel_core_meltdown.jpg',
  'edd_construct_isometric.png',
  'filmchae_making_way.jpg',
  'gizmo_the_canbine.jpg',
  'glassesman_metrocop_in_tunnel.jpg',
  'hauptmann_cone_thief.jpg',
  'hiddenwave8d_noshpa_gmod_workshop.png',
  'hydralisk_fire.png',
  'idiotdoug_bucket_by_the_window.png',
  'ink_railroad.jpg',
  'intruso_orangebox_race.jpg',
  'ivretor_super_valve_bros.png',
  'kushpew_i_want_that_physgun.jpg',
  'kushpew_mom_help.jpg',
  'lemon_juice_dome_land.jpg',
  'lukaswbrr_one_new_universe.png',
  'lunascribbles_poker_in_space.png',
  'madsonium_welcome_to_gmod.jpg',
  'pajtajster_gwick.jpg',
  'paz_3_star_check_in.jpg',
  'paz_prop_hunt_alyx.jpg',
  'piggo_flight_of_the_construct.jpg',
  'ribbit_stools_and_drinks.png',
  'sekai_memories.png',
  'shikardos007_under_the_bridge.png',
  'shut_up_bofreemian_rhapsody.jpg',
  'teops_g_planet.png',
  'thenebeskymuz_city_seventeen.png',
  'underain_midway.jpg',
  'xenonuke_gateway_station.png',
];
const INTERVAL_MS = 30000;
const menu = document.getElementById('startup-menu');
const layers = [...document.querySelectorAll('.menu-background')];
let bag = [], front = 0, next = null, timer = 0;

// A shuffled bag shows every image once before any repeats.
function draw() {
  if (!bag.length) {
    bag = BACKGROUNDS.map((name) => [Math.random(), name]).sort((a, b) => a[0] - b[0]).map((pair) => pair[1]);
  }
  return bag.pop();
}

function preload() {
  const image = new Image();
  image.src = new URL('../public/backgrounds/' + draw(), import.meta.url).href;
  return image.decode().then(() => image.src);
}

async function show() {
  clearTimeout(timer);
  let url = null;
  try { url = await (next || preload()); } catch (error) { console.warn('Menu background failed to load', error); }
  if (menu.classList.contains('menu-hidden')) return;
  if (url) {
    front = 1 - front;
    layers[front].style.backgroundImage = `url("${url}")`;
    layers[front].classList.add('visible');
    layers[1 - front].classList.remove('visible');
  }
  next = preload();
  next.catch(() => {}); // reported when it is shown
  timer = setTimeout(show, url ? INTERVAL_MS : 2000);
}

if (menu && layers.length === 2) {
  new MutationObserver(() => {
    if (!menu.classList.contains('menu-hidden')) return;
    clearTimeout(timer);
    next = null;
    for (const layer of layers) layer.style.backgroundImage = '';
  }).observe(menu, { attributes: true, attributeFilter: ['class'] });
  show();
}
