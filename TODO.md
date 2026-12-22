# Overture Flight Simulator - TODO

## Current Status

The flight simulator has evolved from the original MapLibre-based design to a full Three.js implementation with:
- Real 3D terrain rendering using Terrarium elevation tiles
- PMTiles-based building and road data from Overture Maps
- Mobile touch controls (virtual joystick)

---

## Remaining Tasks

### Collision Detection

- [x] Add indexed building collision detection using swept bounds
- [x] Suppress repeat building collisions after respawn until the plane is clear
- [x] Sweep between frames to prevent fast-moving planes tunnelling through buildings

### UI Improvements

- [ ] Add geocoding rate limiting for location search
- [x] Add coordinate validation and normalization for teleport locations
- [ ] Add "random location" button

### Visual Enhancements

- [ ] Add contrails/trails behind planes
- [ ] Add speed blur effect at high speed
- [ ] Improve plane banking animation visibility

### Audio

- [x] Add engine sound (varies with throttle)
- [x] Add wind sound based on speed
- [x] Add crash sound effect
- [x] Add on-screen mute and volume controls

### Settings Panel

- [ ] Add control sensitivity options
- [ ] Add graphics quality settings
- [ ] Add audio volume controls

### Deployment

- [x] Deploy the frontend to GitHub Pages from `main`
- [ ] Set up custom domain (optional)

---

## Future Enhancements (Out of Scope for MVP)

- [ ] Different plane types with varying characteristics
- [ ] Objectives/missions (fly through rings, races)
- [ ] Voice chat (WebRTC)
- [ ] Replay system
- [ ] Weather simulation
- [ ] Day/night cycle
- [ ] Landing on runways
- [ ] Aerial combat mode
