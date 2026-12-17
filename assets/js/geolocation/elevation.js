// EasyCalculator current elevation. Load once after Leaflet.
(() => {
  'use strict';
  function init() {
    const info = document.getElementById('currentLocationInfo');
    const recent = document.getElementById('recentLocations');
    const button = document.querySelector('.ec-find-button');
    if (!info || !recent) return;
    let map, active, selected;
    const history = [];
    const prompt = 'Select a location to see its elevation.';
    const element = (tag, text, className = '') => {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = text;
      return node;
    };

    function start(message) {
      active?.abort();
      active = new AbortController();
      selected = null;
      info.textContent = message;
      return active.signal;
    }

    async function request(url, signal, read) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, {once: true});
      const timer = setTimeout(cancel, 5500);
      try {
        const response = await fetch(url, {signal: controller.signal, credentials: 'omit'});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await read(response);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }

    // Fallback requests a terrain tile, without sending precise coordinates.
    async function terrain(lat, lng, signal) {
      if (Math.abs(lat) > 85.05112878) throw new Error('Outside tile coverage');
      const n = 2 ** 12;
      const x = (lng + 180) / 360 * n;
      const y = Math.min(n - 1e-8, Math.max(0,
        (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) * n / 2));
      const url = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/' +
        Math.floor(x) + '/' + Math.floor(y) + '.png';
      const blob = await request(url, signal, r => r.blob());
      const img = await createImageBitmap(blob, {colorSpaceConversion: 'none'});
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, Math.floor(x % 1 * img.width), Math.floor(y % 1 * img.height),
          1, 1, 0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        const meters = r * 256 + g + b / 256 - 32768;
        if (!a || meters < -11000 || meters > 9000) throw new Error('Missing terrain');
        return meters;
      } finally { img.close(); }
    }

    async function lookup(lat, lng, signal, current = false) {
      if (signal.aborted) return;
      const point = [lat, lng];
      lng = ((lng + 180) % 360 + 360) % 360 - 180;
      const coords = lat.toFixed(5) + ', ' + lng.toFixed(5);
      info.textContent = 'Checking elevation at ' + coords + '…';
      if (current && map) map.setView(point, 13);
      let meters, fallback = false;
      try {
        const data = await request('https://api.open-elevation.com/api/v1/lookup?locations=' +
          lat.toFixed(5) + ',' + lng.toFixed(5), signal, r => r.json());
        const raw = data?.results?.[0]?.elevation;
        meters = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
        if (!Number.isFinite(meters) || meters < -11000 || meters > 9000)
          throw new Error('Invalid elevation');
      } catch (error) {
        if (signal.aborted) return;
        fallback = true;
        info.textContent = 'Checking backup terrain data…';
        try {
          meters = await terrain(lat, lng, signal);
        } catch {
          if (!signal.aborted) {
            info.replaceChildren(element('div', 'Elevation unavailable for ' + coords + '. ', 'text-danger'));
            const retry = element('button', 'Try again', 'btn btn-sm btn-outline-primary');
            retry.type = 'button';
            retry.onclick = () => lookup(...point, start('Retrying…'), current);
            info.append(retry);
          }
          return;
        }
      }
      if (signal.aborted) return;
      const label = meters.toFixed(1) + ' m / ' + (meters / 0.3048).toFixed(1) + ' ft';
      const source = element('a', fallback ? 'Mapzen Terrain (AWS)' : 'Open-Elevation', 'small');
      source.href = fallback ? 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md'
                             : 'https://open-elevation.com/';
      info.replaceChildren(element('div', label, 'h4 text-primary'),
        element('div', (current ? 'Current location · ' : 'Map point · ') + coords, 'small'), source);
      const row = element('div', '', 'd-flex justify-content-between align-items-center p-2 border-bottom');
      const details = element('div', '');
      details.append(element('strong', label), element('div', coords, 'small text-muted'));
      const remove = element('button', '×', 'btn btn-sm text-danger');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + coords);
      row.append(details, remove);
      recent.prepend(row);
      selected = row;
      const marker = map && L.circleMarker(point, {radius: 6, color: '#1255ad', fillOpacity: 1,
        bubblingMouseEvents: false}).addTo(map).bindPopup(label).openPopup();
      function discard() {
        marker?.remove();
        row.remove();
        history.splice(history.indexOf(discard), 1);
        if (selected === row) info.textContent = prompt;
      }
      remove.onclick = discard;
      history.push(discard);
      if (history.length > 5) history[0]();
    }

    window.getCurrentLocation = () => {
      const signal = start('Finding your location…');
      if (!navigator.geolocation || !window.isSecureContext) {
        info.textContent = 'Location requires HTTPS and browser support. Select a map point instead.';
        return;
      }
      navigator.geolocation.getCurrentPosition(
        ({coords}) => lookup(coords.latitude, coords.longitude, signal, true),
        error => {
          if (!signal.aborted) info.textContent = error.code === 1
            ? 'Location access denied. Allow location access or select a point on the map.'
            : 'Could not locate you. Try again or select a point on the map.';
        }, {timeout: 12000, maximumAge: 30000, enableHighAccuracy: true});
    };
    if (button) button.onclick = window.getCurrentLocation;
    if (!window.L) {
      info.textContent = 'Map unavailable. Try Find My Elevation or reload the page.';
      return;
    }
    map = L.map('map').setView([30, 0], 2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
    }).addTo(map);
    map.on('click', ({latlng}) => lookup(latlng.lat, latlng.lng, start('Checking elevation…')));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
