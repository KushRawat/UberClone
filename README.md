# Uber Clone (Node + React + Socket.IO)

**Live:** https://uberclone-yjfx.onrender.com/

A super-minimal Uber-style demo to showcase core flows:

- **Rider** → enter **Pickup** & **Drop**, create ride request  
- **Driver** → see live requests, **Accept / Decline**  
- Real-time updates powered by **Socket.IO**  
- Single Node server serves the UI (no build step), **in-memory state**

## Stack
- **Backend:** Node.js, Express, Socket.IO  
- **Frontend:** React via CDN + Babel (inline JSX)  
- **State:** In-memory (demo only)

## Run locally
```bash
npm install
npm start
# open http://localhost:3000 in two tabs:
#   Tab A → choose as Rider → Request Ride
#   Tab B → choose as Driver → Accept/Decline