/* Site settings.
   api:     where the /api functions live: your Vercel address. The pages on GitHub Pages (resetonmeteora.site) only
            serve files, so they call the server there. A page opened on a *.vercel.app address always uses that same
            address instead, so a new Vercel project works on its own address straight away.
   preview: true only for the design preview. It shows example coins and turns launching off.
   (Preview builds also set exampleSolUsd, an example SOL price the page labels as one. Never set it here.) */
const VERCEL = 'https://reset-delta-bay.vercel.app';
const onVercel = typeof location !== 'undefined' && /\.vercel\.app$/.test(location.hostname);

export default {
  api: onVercel ? '' : VERCEL,
  preview: false,
};
