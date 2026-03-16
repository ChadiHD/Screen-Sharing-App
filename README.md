
# Gather-alt (SignalR + Angular WebRTC Screen Share)

A minimal screen‑sharing signaling stack:

- **Backend:** ASP.NET Core (.NET 9) + SignalR (MessagePack) for real-time signaling and lightweight in‑memory session tracking.
- **Frontend:** Angular client (Client/) using WebRTC (screen capture via `getDisplayMedia`) and SignalR for offers/answers/ICE exchange.
- **Purpose:** Demonstrates incremental screen sharing via WebRTC with a custom session concept (not persisted) and basic participant notifications.

---

## Features

| Area        | Description |
|-------------|-------------|
| Signaling   | SignalR hub (`/hubs/signaling`) with MessagePack for reduced payload size. |
| Sessions    | In-memory session map (not persistent). Create, check existence, join, leave. |
| Presence    | Broadcast `user-joined`, `user-left`, and `participants` count. |
| WebRTC      | STUN-based peer discovery + screen capture via `navigator.mediaDevices.getDisplayMedia`. |
| Diff Capture (server code) | Block-based screen difference capture service (not yet wired to WebRTC). |
| Angular Service | `SignalRService` (connection lifecycle, rejoin after reconnect) + `WebRTCService` (peer connection lifecycle). |

---

## Folder Structure (Relevant)


Gather-alt/
  Program.cs
  Hubs/
    SignalingHub.cs
  Controllers/        (legacy REST signaling controller – can be removed if unused)
  ScreenShareService/ (block diff capture support)
  Client/
    src/app/services/
      signalr.service.ts
      webrtc.service.ts
    src/app/components/session-authentication/
      screen-share.component.*
    .gitignore


---

## Prerequisites

| Tool | Version (minimum) |
|------|-------------------|
| .NET SDK | 9.0 (preview/RC as applicable) |
| Node.js  | 18+ (LTS recommended) |
| npm      | Bundled with Node |
| Browser  | Chrome / Edge / Firefox (needs screen capture + WebRTC) |

Trust the dev HTTPS certificate (first time only):

dotnet dev-certs https --trust


---

## Backend Setup (ASP.NET Core)

From repo root:


dotnet restore
dotnet build
dotnet run


Default listening URL (assuming Kestrel default + HTTPS):  
`https://localhost:7214`

Key backend code (Program.cs):

builder.Services
    .AddSignalR()
    .AddMessagePackProtocol();

builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowAngular", p => p
        .WithOrigins("http://localhost:4200")
        .AllowAnyHeader()
        .AllowAnyMethod()
        .AllowCredentials());
});

app.MapHub<SignalingHub>("/hubs/signaling");


If you serve Angular over **https://localhost:4200**, add that origin too.

---

## Frontend Setup (Angular Client)

From `Gather-alt/Client`:


npm install
npm start   # or: npx ng serve


Dev server defaults to: `http://localhost:4200`

---

## Running End‑to‑End

1. Start backend (`dotnet run`).
2. Start Angular dev server (`npm start` in Client).
3. Open two different browser profiles (or one incognito window).
4. In one window:
   - Enter a User ID.
   - Click “Create Session” (generates a GUID session).
5. In the second window:
   - Enter the Session ID + a different User ID.
   - Click “Join Session”.
6. Click “Start Screen Share” on the sharing side.
7. Remote side should see the stream after offer/answer/ICE exchange.

---

## Core Concepts

### Sessions (Hub)
`SignalingHub` exposes:
- `CreateSession(sessionId)` → bool
- `SessionExists(sessionId)` → bool
- `JoinSession(sessionId, userId)`
- `LeaveSession(sessionId)`
- `SendSignal(sessionId, payload)` (restricted to members)

In-memory collections:
- `SessionUsers` (session → (userId set))
- `Connections` (connectionId → user + joined sessions)

No persistence. A server restart forgets sessions.

### Signal Flow
1. Creator calls `CreateSession`.
2. Both peers call `JoinSession` with `sessionId` and `userId`.
3. Peer initiating share:
   - Screen capture → add tracks → `createOffer` → send via SignalR.
4. Receiver sets remote offer → creates answer → sends answer.
5. ICE candidates exchanged (`onicecandidate`) via `SendSignal`.

---

## Frontend Services Overview

### signalr.service.ts (simplified)

await connect();
await createSession(sessionId);      // or: sessionExists() + joinSession()
await joinSession(sessionId, userId);
await sendSignal(sessionId, { type: 'offer', ... });

Handles:
- Automatic reconnect
- Rejoining groups after reconnect
- MessagePack protocol
- Participants updates

### webrtc.service.ts
Encapsulates:
- `RTCPeerConnection` creation
- STUN servers
- Offer/Answer creation
- ICE candidate relay
- Screen capture (`getDisplayMedia`)

---

## Production Considerations

| Concern | Action |
|---------|--------|
| TURN relay | Add TURN server (coturn) for NAT traversal beyond STUN. |
| Auth & Authorization | Add authentication (JWT/cookies) and validate user identity in Hub. |
| Persistence | Replace in-memory dictionaries with DB / cache (Redis, SQL). |
| Scale-out | Use Redis backplane: `AddSignalR().AddStackExchangeRedis(...)`. |
| Session Security | Generate session tokens/keys instead of user-supplied IDs. |
| Limiting | Rate-limit signaling methods to prevent abuse. |
| HTTPS Enforcement | Enforce HSTS / production certs. |

---

## Common Issues & Fixes

| Symptom | Cause | Fix |
|---------|-------|-----|
| WebSocket interrupted | Cert not trusted / wrong origin | Trust dev cert; add origin to CORS. |
| No remote video | Offer/answer race or missing tracks | Ensure `startScreenShare` before `createOffer`; keep video elements mounted. |
| Spinner stuck | `currentSessionId` set before init done | (Already fixed) set only after peer connection init resolves. |
| No messages received | Wrong hub method signature | Ensure `SendSignal(sessionId, payload)` invocation. |
| Participants incorrect | Using stream heuristic | Use hub `participants` message (already implemented). |

---

## Extending

| Feature | Approach |
|---------|----------|
| Chat in session | Add `type: 'chat'` payload and UI to render messages. |
| Multiple viewers | Current model supports it; each viewer joins same session. |
| Recording | Use `MediaRecorder` on local or remote stream (client side). |
| Bandwidth adapt | Use simulcast or `getDisplayMedia` constraints + `RTCRtpSender.setParameters()`. |
| Delta image streaming server-side | Integrate `ScreenShareService` results into a WebRTC data channel or separate SignalR channel. |

---

## Security Warnings

- Screen capture requires user consent; browsers may block insecure origins.
- No authentication: anyone with a Session ID can join.
- No TURN: peer connection may fail behind symmetric NAT or corporate firewalls.
- In-memory store: data loss on restart.

---

## Quick Start (TL;DR)


# Backend
dotnet run

# Frontend
cd Client
npm install
npm start


Open two browser contexts → create session in one → join in another → start screen share.

---

## Future Hardening Ideas

| Idea | Benefit |
|------|---------|
| Typed signaling DTOs | Compile-time safety across client/server. |
| Retry logic for offers | Handle glare / simultaneous offer creation. |
| Polite peer negotiation | Avoid offer collisions (glare resolution). |
| Metrics/logging | Observability for connection and session events. |
| Unit/Integration tests | Prevent regressions on hub contract changes. |

---