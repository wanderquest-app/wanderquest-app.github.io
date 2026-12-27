# Track My Travel

A travel journal for people studying or traveling in Europe and North Africa.

- **Explore** 43 countries, 80 cities and 646 places, with links for trains, flights and maps.
- **Plan** the landmarks you want to see.
- **Visited**: mark a place when you get there. If your phone's location puts you within 300 m, the visit is verified.
- **Passport**: city stamps, plus a photo collage of your memories. You can add a memory from anywhere, not just the listed landmarks.

Everything is saved on the device, and in your account if you make one. Light and dark mode are in Settings. Use "Save backup" on the Passport screen to keep a copy.

## Running it

It's a static site with no build step. Any web server works; GitHub Pages serves it as is.
Location and installing to the home screen need HTTPS, which GitHub Pages provides.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `data.js`: cities and landmarks
- `sw.js`: offline support
- `manifest.json`, `icons/`: home-screen install
