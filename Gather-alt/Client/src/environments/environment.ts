// Production environment
export const environment = {
  production: true,
  webrtc: {
    // Replace with your real TURN host and credentials for production
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302'] },
      {
        urls: [
          'turn:165.22.68.95:3478?transport=udp',
          'turn:165.22.68.95:3478?transport=tcp',
          'turn:165.22.68.95:5349?transport=tcp'
        ],
        username: 'webrtc',
        credential: 'StrongPassword123'
      }
    ] as RTCIceServer[],
    iceTransportPolicy: 'relay'
  }
};
