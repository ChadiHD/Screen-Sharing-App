// Development environment
export const environment = {
  production: false,
  webrtc: {
    // You can switch to 'relay' temporarily to verify TURN works in dev
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      {
        urls: [
          'turn:turn.dev-domain.com:3478?transport=udp',
          'turn:turn.dev-domain.com:3478?transport=tcp',
          'turns:turn.dev-domain.com:5349?transport=tcp'
        ],
        username: '<DEV-TURN-USERNAME>',
        credential: '<DEV-TURN-CREDENTIAL>'
      }
    ] as RTCIceServer[],
    iceTransportPolicy: 'all' as RTCIceTransportPolicy
  }
};
