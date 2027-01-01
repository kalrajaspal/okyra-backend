# Liveness page

The AWS Face Liveness widget that the mobile app opens in a WebView (`https://<server>/liveness/`).
The built files are committed in `../public/liveness` and served by `src/app.ts`, so the server needs no build step for it.

Only rebuild when you change this page:

    cd liveness-page && npm install && npm run build
    rm -rf ../public/liveness && cp -r dist ../public/liveness
