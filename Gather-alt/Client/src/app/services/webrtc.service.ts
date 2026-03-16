import { Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
import { BehaviorSubject, Subscription } from 'rxjs';
import { SignalRService, SignalMessage } from './signalr.service';

@Injectable({
  providedIn: 'root'
})
export class WebRTCService {
  private peerConnection?: RTCPeerConnection;
  private localStream?: MediaStream;
  private remoteStreamSubject = new BehaviorSubject<MediaStream | null>(null);
  private localStreamSubject = new BehaviorSubject<MediaStream | null>(null);
  private messagesSub?: Subscription;

  public remoteStream$ = this.remoteStreamSubject.asObservable();
  public localStream$ = this.localStreamSubject.asObservable();

  private sessionId = '';
  private userId = '';

  // Load ICE configuration from environment
  private readonly iceServers: RTCIceServer[] = environment.webrtc.iceServers;
  private readonly iceTransportPolicy: RTCIceTransportPolicy = (() => {
    const policy = environment.webrtc.iceTransportPolicy;
    return policy === 'relay' || policy === 'all' ? policy : 'all';
  })();

  private remoteMediaStream = new MediaStream();

  // Perfect negotiation state
  private makingOffer = false;
  private ignoreOffer = false;
  private pendingCandidates: RTCIceCandidateInit[] = [];

  // Session roles
  private isInitiator = false;          // creator = true, joiner = false
  private localChangePending = false;   // we changed local tracks and need to offer

  // Lock m-line order via transceivers (video first, then audio)
  private videoTransceiver?: RTCRtpTransceiver;
  private audioTransceiver?: RTCRtpTransceiver;

  constructor(private readonly signalR: SignalRService) {}

  // Ensure we always send/receive plain { type, sdp } objects
  private toDesc(data: any): RTCSessionDescriptionInit {
    let d = data;
    if (!d) throw new Error('Empty SessionDescription payload');
    if (typeof d === 'string') {
      try { d = JSON.parse(d); } catch { /* keep as string to fail shape check */ }
    }
    if (d && typeof d === 'object' && 'description' in d && d.description) {
      d = d.description;
    }
    if (d && typeof d.type === 'number') {
      const map: Record<number, RTCSdpType> = { 0: 'offer', 1: 'pranswer', 2: 'answer' };
      d.type = map[d.type] ?? d.type;
    }
    if (!d || typeof d.sdp !== 'string' || typeof d.type !== 'string') {
      throw new Error('Invalid SessionDescription shape');
    }
    return { type: d.type as RTCSdpType, sdp: d.sdp };
  }

  private localDescPayload(pc: RTCPeerConnection): { type: RTCSdpType; sdp: string } | null {
    const ld = pc.localDescription;
    if (!ld) return null;
    const type = (ld as any).type as RTCSdpType;
    const sdp = (ld as any).sdp as string | undefined;
    return type && typeof sdp === 'string' ? { type, sdp } : null;
  }

  async initializePeerConnection(sessionId: string, userId: string, isInitiator = false): Promise<void> {
    this.sessionId = sessionId;
    this.userId = userId;
    this.isInitiator = isInitiator;

    await this.signalR.connect();
    await this.signalR.joinSession(sessionId, userId);

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceTransportPolicy: this.iceTransportPolicy
    });
  this.peerConnection = pc;
  // Reset remote aggregator for a fresh session
  this.remoteMediaStream = new MediaStream();

    // Pre-create transceivers in a fixed order to stabilize m-lines
    this.videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
    this.audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const msg: SignalMessage = {
          type: 'ice-candidate',
          sessionId: this.sessionId,
          userId: this.userId,
          data: event.candidate
        };
        this.signalR.sendSignal(this.sessionId, msg);
      }
    };
    // Extra visibility into ICE failures
    (pc as any).onicecandidateerror = (ev: any) => {
      try { console.error('ICE candidate error:', ev?.errorText || ev); } catch {}
    };

    pc.ontrack = (event) => {
      const track = event.track;
      // Always assemble into our aggregator to manage lifecycle consistently
      if (!this.remoteMediaStream.getTracks().includes(track)) {
        this.remoteMediaStream.addTrack(track);
      }
      // React to track lifecycle to hide/show remote view properly
      track.onended = () => this.handleRemoteTrackEnded(track);
      track.onmute = () => this.checkRemoteStreamTracks();
      track.onunmute = () => this.checkRemoteStreamTracks();
      this.remoteStreamSubject.next(this.remoteMediaStream);
    };

    pc.onnegotiationneeded = async () => {
      // Initiator-only offers to avoid glare; joiner requests renegotiation instead
      if (!this.isInitiator) return;
      if (this.makingOffer || pc.signalingState !== 'stable') return;
      try {
        this.makingOffer = true;
        await pc.setLocalDescription(await pc.createOffer());
        const msg: SignalMessage = {
          type: 'offer',
          sessionId: this.sessionId,
          userId: this.userId,
          data: this.localDescPayload(pc)
        };
        await this.signalR.sendSignal(this.sessionId, msg);
      } catch (e) {
        console.error('Negotiation failed:', e);
      } finally {
        this.makingOffer = false;
        this.localChangePending = false;
      }
    };

    pc.onconnectionstatechange = () => {
      console.log('WebRTC connectionState:', pc.connectionState);
    };
    pc.oniceconnectionstatechange = () => {
      console.log('ICE connectionState:', pc.iceConnectionState);
    };
    pc.onicegatheringstatechange = () => {
      console.log('ICE gatheringState:', pc.iceGatheringState);
    };

    this.messagesSub = this.signalR.messages$.subscribe(m => this.handleSignalMessage(m));

    // Ensure negotiation actually starts
    if (this.isInitiator) {
      if (pc.signalingState === 'stable' && !this.makingOffer) {
        try { await this.createOffer(); } catch (e) { console.warn('Initial createOffer failed:', e); }
      }
    } else {
      // Ask initiator to negotiate in case their handler missed negotiationneeded
      this.requestRenegotiateWithFallback('initial join');
    }
  }

  async startScreenShare(): Promise<void> {
    if (!this.peerConnection) throw new Error('Peer connection not initialized');
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    this.localStream = stream;
    this.localStreamSubject.next(stream);

    const vTrack = stream.getVideoTracks()[0] || null;
    const aTrack = stream.getAudioTracks()[0] || null;

    // Mark that we changed local media; triggers onnegotiationneeded path
    this.localChangePending = true;

    if (this.videoTransceiver?.sender) {
      await this.videoTransceiver.sender.replaceTrack(vTrack);
    }
    if (this.audioTransceiver?.sender) {
      await this.audioTransceiver.sender.replaceTrack(aTrack);
    }

    if (vTrack) vTrack.onended = () => this.stopScreenShare();

    // Trigger renegotiation: initiator creates offer; joiner requests it
    const pc = this.peerConnection!;
    if (this.isInitiator) {
      if (pc.signalingState === 'stable' && !this.makingOffer) {
        await this.createOffer().catch(err => console.warn('createOffer after share failed:', err));
      }
    } else {
      this.requestRenegotiateWithFallback('after share');
    }
  }

  stopScreenShare(): void {
    if (this.localStream) {
      this.localStream.getTracks().forEach(track => track.stop());
      this.localStream = undefined;
      this.localStreamSubject.next(null);
    }
    this.videoTransceiver?.sender.replaceTrack(null).catch(() => {});
    this.audioTransceiver?.sender.replaceTrack(null).catch(() => {});
    // Mark local change and attempt renegotiation so the remote stops receiving
    this.localChangePending = true;
    const pc = this.peerConnection;
    if (this.isInitiator) {
      if (pc && pc.signalingState === 'stable' && !this.makingOffer) {
        this.createOffer().catch(err => console.warn('createOffer after stop failed:', err));
      }
    } else {
      this.requestRenegotiateWithFallback('after stop');
    }
  }

  /**
   * Resume screen sharing using existing transceivers without creating a new session.
   * Replaces the sender tracks and triggers renegotiation if needed.
   */
  async resumeScreenShare(constraints: DisplayMediaStreamOptions = { video: true, audio: true }): Promise<void> {
    if (!this.peerConnection) throw new Error('Peer connection not initialized');
    const stream = await navigator.mediaDevices.getDisplayMedia(constraints);
    this.localStream = stream;
    this.localStreamSubject.next(stream);

    const vTrack = stream.getVideoTracks()[0] || null;
    const aTrack = stream.getAudioTracks()[0] || null;

    // Mark that we changed local media; triggers onnegotiationneeded path
    this.localChangePending = true;

    if (this.videoTransceiver?.sender) {
      await this.videoTransceiver.sender.replaceTrack(vTrack);
    }
    if (this.audioTransceiver?.sender) {
      await this.audioTransceiver.sender.replaceTrack(aTrack);
    }

    if (vTrack) vTrack.onended = () => this.stopScreenShare();

    const pc = this.peerConnection;
    if (this.isInitiator) {
      if (pc && pc.signalingState === 'stable' && !this.makingOffer) {
        await this.createOffer().catch(err => console.warn('createOffer after resume failed:', err));
      }
    } else {
      this.requestRenegotiateWithFallback('after resume');
    }
  }

  async createOffer(): Promise<void> {
    if (!this.peerConnection) throw new Error('Peer connection not initialized');
  if (!this.isInitiator) return; // Only initiator sends offers
    const pc = this.peerConnection;
    if (this.makingOffer || pc.signalingState !== 'stable') return;
    try {
      this.makingOffer = true;
      await pc.setLocalDescription(await pc.createOffer());
      const msg: SignalMessage = {
        type: 'offer',
        sessionId: this.sessionId,
        userId: this.userId,
        data: this.localDescPayload(pc)
      };
      await this.signalR.sendSignal(this.sessionId, msg);
    } finally {
      this.makingOffer = false;
      this.localChangePending = false;
    }
  }

  async createAnswer(offer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.peerConnection) throw new Error('Peer connection not initialized');
    const pc = this.peerConnection;

    // Handle collision with rollback for polite peer
    const offerCollision = this.makingOffer || pc.signalingState !== 'stable';
    if (offerCollision) {
      try {
        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
      } catch (_) {
        // Ignore if rollback not needed/supported
      }
    }

    await pc.setRemoteDescription(this.toDesc(offer));
    await this.flushPendingCandidates();

    await pc.setLocalDescription(await pc.createAnswer());
    const msg: SignalMessage = {
      type: 'answer',
      sessionId: this.sessionId,
      userId: this.userId,
      data: this.localDescPayload(pc)
    };
    await this.signalR.sendSignal(this.sessionId, msg);
  }

  private async handleSignalMessage(message: SignalMessage): Promise<void> {
    if (message.sessionId !== this.sessionId || message.userId === this.userId) return;
    if (!this.peerConnection) return;

  const pc = this.peerConnection;
  // Define politeness by role: joiner is polite, initiator is not
  const isPolite = !this.isInitiator;

    try {
      switch (message.type) {
        case 'offer': {
          const offer = this.toDesc(message.data);
          const offerCollision = this.makingOffer || pc.signalingState !== 'stable';
          this.ignoreOffer = !isPolite && offerCollision;
          if (this.ignoreOffer) {
            // Impolite peer ignores colliding remote offer; initiator-only offers reduce glare
            return;
          }
          if (offerCollision) {
            try { await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit); } catch {}
          }
          // Remote offer means negotiation came from the other side; clear our pending-local flag
          this.localChangePending = false;

          await pc.setRemoteDescription(offer);
          this.refreshRemoteStreamFromReceivers();
          await this.flushPendingCandidates();
          await pc.setLocalDescription(await pc.createAnswer());
          const msg: SignalMessage = {
            type: 'answer',
            sessionId: this.sessionId,
            userId: this.userId,
            data: this.localDescPayload(pc)
          };
          await this.signalR.sendSignal(this.sessionId, msg);
          break;
        }
        case 'answer': {
          const answer = this.toDesc(message.data);
          if (pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(answer);
            this.refreshRemoteStreamFromReceivers();
            await this.flushPendingCandidates();
          } else {
            console.warn('Unexpected answer in state:', pc.signalingState);
          }
          break;
        }
        case 'ice-candidate': {
          const raw = message.data as RTCIceCandidateInit | string;
          let candidate: RTCIceCandidateInit;
          if (typeof raw === 'string') {
            try { candidate = JSON.parse(raw); } catch { console.warn('Bad ICE candidate string'); break; }
          } else {
            candidate = raw;
          }
          if (pc.remoteDescription) {
            await pc.addIceCandidate(candidate).catch(err => console.warn('addIceCandidate failed:', err));
          } else {
            this.pendingCandidates.push(candidate);
          }
          break;
        }
        case 'user-joined':
          console.log('Peer joined:', message.userId);
          break;
        case 'user-left':
          console.log('Peer left:', message.userId);
          break;
        case 'renegotiate': {
          // Joiner requests renegotiation; only initiator should generate an offer
          if (this.isInitiator && pc.signalingState === 'stable' && !this.makingOffer) {
            await this.createOffer().catch(err => console.warn('renegotiate offer failed:', err));
          }
          break;
        }
      }
    } catch (err) {
      console.error('Error handling signal:', err);
    }
  }

  private async flushPendingCandidates(): Promise<void> {
    if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
    const queued = this.pendingCandidates.splice(0);
    for (const c of queued) {
      try {
        await this.peerConnection.addIceCandidate(c);
      } catch (e) {
        console.warn('Queued addIceCandidate failed:', e);
      }
    }
  }

  async disconnect(): Promise<void> {
    try {
      await this.signalR.leaveSession(this.sessionId);
    } catch (err) {
      console.error('Cannot diconnect:', err);
    }
    this.stopScreenShare();

    if (this.peerConnection) {
      try { this.peerConnection.close(); } catch {}
      this.peerConnection = undefined;
    }

    this.messagesSub?.unsubscribe();
  this.remoteMediaStream.getTracks().forEach(t => this.remoteMediaStream.removeTrack(t));
  this.remoteStreamSubject.next(null);
    this.localStreamSubject.next(null);
    this.pendingCandidates = [];
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.sessionId = '';
    this.userId = '';
  }

  // Remove ended/muted tracks and emit null when no live tracks remain
  private handleRemoteTrackEnded(track: MediaStreamTrack): void {
    try { this.remoteMediaStream.removeTrack(track); } catch {}
    this.checkRemoteStreamTracks();
  }

  private checkRemoteStreamTracks(): void {
    // If any track is live, keep showing the stream; otherwise emit null to hide
    const hasLive = this.remoteMediaStream.getTracks().some(t => t.readyState === 'live');
    if (hasLive) {
      this.remoteStreamSubject.next(this.remoteMediaStream);
    } else {
      // Clear aggregator to ensure hidden state on UI
      this.remoteMediaStream.getTracks().forEach(t => this.remoteMediaStream.removeTrack(t));
      this.remoteStreamSubject.next(null);
    }
  }

  // Build/refresh the aggregated remote stream from current RTCRtpReceivers
  private refreshRemoteStreamFromReceivers(): void {
    if (!this.peerConnection) return;
    const receivers = this.peerConnection.getReceivers?.() ?? [];
    let added = 0;
    for (const r of receivers) {
      const track = r.track as MediaStreamTrack | null;
      if (!track) continue;
      if (!this.remoteMediaStream.getTracks().includes(track)) {
        try { this.remoteMediaStream.addTrack(track); } catch {}
        track.onended = () => this.handleRemoteTrackEnded(track);
        track.onmute = () => this.checkRemoteStreamTracks();
        track.onunmute = () => this.checkRemoteStreamTracks();
        added++;
      }
    }
    if (receivers.length > 0) {
      this.remoteStreamSubject.next(this.remoteMediaStream);
    }
  }

  // Ask initiator to renegotiate; if nothing happens shortly, as polite peer create an offer as fallback
  private requestRenegotiateWithFallback(reason: string, timeoutMs = 1200): void {
    if (!this.peerConnection) return;
    const pc = this.peerConnection;
    const msg: SignalMessage = { type: 'renegotiate', sessionId: this.sessionId, userId: this.userId, data: undefined as any };
    try {
      this.signalR.sendSignal(this.sessionId, msg);
    } catch {}

    const startState = pc.signalingState;
    setTimeout(async () => {
      // If still stable and no local offer made, create a polite fallback offer
      if (!this.peerConnection) return;
      if (this.isInitiator) return; // initiator should have handled it
      if (this.makingOffer) return;
      if (pc.signalingState !== 'stable') return;
      try {
        await this.createPoliteFallbackOffer();
      } catch (e) {
        console.warn('Polite fallback offer failed:', e);
      }
    }, timeoutMs);
  }

  // Create an offer even as a non-initiator (polite peer). Safe with perfect negotiation.
  private async createPoliteFallbackOffer(): Promise<void> {
    if (!this.peerConnection) return;
    const pc = this.peerConnection;
    if (this.makingOffer || pc.signalingState !== 'stable') return;
    try {
      this.makingOffer = true;
      await pc.setLocalDescription(await pc.createOffer());
      const msg: SignalMessage = {
        type: 'offer',
        sessionId: this.sessionId,
        userId: this.userId,
        data: this.localDescPayload(pc)
      };
      await this.signalR.sendSignal(this.sessionId, msg);
    } finally {
      this.makingOffer = false;
      this.localChangePending = false;
    }
  }
}
