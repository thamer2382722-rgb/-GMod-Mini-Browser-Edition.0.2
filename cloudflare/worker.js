const GAME_ORIGIN = "https://thamer2382722-rgb.github.io";
const WORKSHOP_APP_ID = "4000";
const MAX_RESULTS = 30;

function cors(origin) {
  return {
    "Access-Control-Allow-Origin": GAME_ORIGIN,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function extractIds(html) {
  const patterns = [
    /data-publishedfileid=["'](\d{5,})["']/gi,
    /publishedfileid["']?\s*[:=]\s*["']?(\d{5,})/gi,
    /sharedfiles\/filedetails\/\?id=(\d{5,})/gi
  ];
  const ids = new Set();
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      ids.add(match[1]);
      if (ids.size >= MAX_RESULTS) return [...ids];
    }
  }
  return [...ids];
}

async function getDetails(ids) {
  const body = new URLSearchParams();
  body.set("itemcount", String(ids.length));
  ids.forEach((id, index) => body.set("publishedfileids[" + index + "]", id));
  const response = await fetch(
    "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    }
  );
  if (!response.ok) throw new Error("Steam item details returned HTTP " + response.status);
  const data = await response.json();
  return data?.response?.publishedfiledetails || [];
}

async function isGMAFile(fileUrl) {
  let parsed;
  try { parsed = new URL(fileUrl); } catch { return false; }
  if (parsed.protocol !== "https:" ||
      !(parsed.hostname.endsWith(".steamusercontent.com") ||
        parsed.hostname.endsWith(".akamaihd.net"))) return false;

  let reader;
  try {
    const response = await fetch(parsed, {
      headers: { "Range": "bytes=0-4" },
      redirect: "follow"
    });
    if (!response.ok || !response.body) return false;
    reader = response.body.getReader();
    const firstBytes = [];
    let total = 0;
    while (total < 5) {
      const part = await reader.read();
      if (part.done) break;
      firstBytes.push(part.value);
      total += part.value.length;
    }
    const header = new Uint8Array(Math.min(total, 5));
    let offset = 0;
    for (const part of firstBytes) {
      const take = Math.min(part.length, header.length - offset);
      if (take > 0) header.set(part.subarray(0, take), offset);
      offset += take;
      if (offset >= header.length) break;
    }
    return header.length === 5 &&
      header[0] === 71 && header[1] === 77 &&
      header[2] === 65 && header[3] === 68 &&
      header[4] >= 1 && header[4] <= 3;
  } catch {
    return false;
  } finally {
    try { await reader?.cancel(); } catch {}
  }
}

async function getOneDetail(id) {
  const details = await getDetails([id]);
  const item = details.find(entry => String(entry.publishedfileid) === String(id));
  if (!item || Number(item.result) !== 1) throw new Error("Steam could not find this public Workshop item.");
  return item;
}

export default {
  async fetch(request) {
    const origin = request.headers.get("Origin") || "";
    const headers = cors(origin);
    if (origin && origin !== GAME_ORIGIN) {
      return new Response("Origin not allowed", { status: 403 });
    }
    if (request.method === "OPTIONS") return new Response(null, { headers });
    if (request.method !== "GET") return json({ ok: false, error: "GET only." }, 405, headers);

    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({ ok: true, service: "GMod Workshop API" }, 200, headers);
    }

    if (url.pathname === "/search") {
      const query = (url.searchParams.get("q") || "").trim().slice(0, 100);


      try {
        const browse = new URL("https://steamcommunity.com/workshop/browse/");
        browse.searchParams.set("appid", WORKSHOP_APP_ID);
        if (query) browse.searchParams.set("searchtext", query);
        const page = await fetch(browse, {
          headers: { "Accept": "text/html", "User-Agent": "Mozilla/5.0" },
          redirect: "follow"
        });
        if (!page.ok) return json({ ok: false, error: "Steam Workshop search returned HTTP " + page.status }, 502, headers);
        const html = await page.text();
        const ids = extractIds(html);
        if (!ids.length) {
          return json({
            ok: true,
            items: [],
            message: "Steam returned its page, but no public item IDs were found in the page markup.",
            diagnostic: { htmlLength: html.length, titleFound: /workshop/i.test(html) }
          }, 200, headers);
        }

        const details = await getDetails(ids);
        const validDetails = details.filter(item =>
          Number(item.result) === 1 &&
          (!item.consumer_appid || String(item.consumer_appid) === WORKSHOP_APP_ID)
        );
        const checked = await Promise.all(validDetails.map(async item => {
          const id = String(item.publishedfileid);
          const fileUrl = typeof item.file_url === "string" ? item.file_url : "";
          const downloadAvailable = await isGMAFile(fileUrl);
          return {
            id,
            title: item.title || ("Workshop item " + id),
            previewUrl: item.preview_url || "",
            fileSize: item.file_size || "",
            downloadAvailable,
            downloadUrl: downloadAvailable ? new URL("/download?id=" + encodeURIComponent(id), url.origin).toString() : "",
            workshopUrl: "https://steamcommunity.com/sharedfiles/filedetails/?id=" + encodeURIComponent(id)
          };
        }));
        const items = checked.filter(item => item.downloadAvailable && item.downloadUrl);

        return json({
          ok: true,
          items,
          stats: {
            idsFound: ids.length,
            detailsFound: validDetails.length,
            gmaVerified: items.length,
            checked: checked.length,
            maxItemsChecked: MAX_RESULTS
          }
        }, 200, headers);
      } catch (error) {
        return json({ ok: false, error: String(error?.message || error) }, 502, headers);
      }
    }

    if (url.pathname === "/download") {
      const id = (url.searchParams.get("id") || "").trim();
      if (!/^\d{5,}$/.test(id)) return json({ ok: false, error: "Invalid Workshop ID." }, 400, headers);
      try {
        const item = await getOneDetail(id);
        const declaredSize = Number(item.file_size || 0);
        if (declaredSize > 250 * 1024 * 1024) {
          return json({ ok: false, error: "This addon is larger than the 250 MB browser import limit." }, 413, headers);
        }
        const fileUrl = typeof item.file_url === "string" ? item.file_url : "";
        if (!await isGMAFile(fileUrl)) {
          return json({ ok: false, error: "This Workshop item is not a verified GMA archive. Only GMAD files are allowed." }, 415, headers);
        }
        const parsed = new URL(fileUrl);
        const file = await fetch(parsed, { redirect: "follow" });
        if (!file.ok || !file.body) {
          return json({ ok: false, error: "Steam's file server returned HTTP " + file.status }, 502, headers);
        }
        const downloadHeaders = {
          ...headers,
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="workshop_' + id + '.gma"',
          "Cache-Control": "no-store"
        };
        const length = file.headers.get("Content-Length");
        if (length) downloadHeaders["Content-Length"] = length;
        return new Response(file.body, { status: 200, headers: downloadHeaders });
      } catch (error) {
        return json({ ok: false, error: String(error?.message || error) }, 502, headers);
      }
    }

    return json({ ok: false, error: "Use /search?q=weapons or /download?id=WORKSHOP_ID" }, 404, headers);
  }
};
