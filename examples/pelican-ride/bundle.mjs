import { readFile } from 'node:fs/promises';

export async function loadPelicanRide() {
  const [html, css, script, coast] = await Promise.all([
    readFile(new URL('index.html', import.meta.url), 'utf8'),
    readFile(new URL('styles.css', import.meta.url), 'utf8'),
    readFile(new URL('ride.js', import.meta.url), 'utf8'),
    readFile(new URL('coast.webp', import.meta.url)),
  ]);
  return html
    .replace('<link rel="stylesheet" href="styles.css">', () => `<style>\n${css}\n</style>`)
    .replace('<script src="ride.js"></script>', () => `<script>\n${script}\n</script>`)
    .replace('src="coast.webp"', () => `src="data:image/webp;base64,${coast.toString('base64')}"`);
}

export async function pelicanRideTask() {
  const title = 'Pelican Ride';
  return {
    kind: 'custom', title, outputName: title,
    config: { html: await loadPelicanRide(), initialState: { title, autoplay: true, caption: 'Choose a stop on the route.' } },
    ui: {
      toolbar: { footer: ['zoom'] },
      panel: { title: 'Ride notes', fields: [{ id: 'note', type: 'text', label: 'Change' }] },
    },
  };
}
