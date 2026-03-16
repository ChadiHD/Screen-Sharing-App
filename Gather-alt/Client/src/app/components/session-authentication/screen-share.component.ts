import { Component, OnInit, OnDestroy, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { WebRTCService } from '../../services/webrtc.service';
import { BehaviorSubject, Observable } from 'rxjs';
import { SignalRService } from '../../services/signalr.service';

@Component({
  selector: 'app-screen-share',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './screen-share.component.html',
  styleUrl: './screen-share.component.css'
})
export class ScreenShareComponent implements OnInit, OnDestroy {
  @ViewChild('localVideo') localVideo!: ElementRef<HTMLVideoElement>;
  @ViewChild('remoteVideo') remoteVideo!: ElementRef<HTMLVideoElement>;
  userId = '';
  joinUserId = '';
  joinSessionId = '';
  // Reactive session and sharing state
  private readonly currentSessionIdSubject = new BehaviorSubject<string>('');
  readonly currentSessionId$ = this.currentSessionIdSubject.asObservable();

  private readonly isSharingSubject = new BehaviorSubject<boolean>(false);
  readonly isSharing$ = this.isSharingSubject.asObservable();
  // Loading and error state as observables
  private readonly isLoadingSubject = new BehaviorSubject<boolean>(false);
  readonly isLoading$ = this.isLoadingSubject.asObservable();

  private readonly loadingMessageSubject = new BehaviorSubject<string>('');
  readonly loadingMessage$ = this.loadingMessageSubject.asObservable();

  private readonly errorMessageSubject = new BehaviorSubject<string>('');
  readonly errorMessage$ = this.errorMessageSubject.asObservable();

  // Observables exposed to the template
  isConnected$!: Observable<boolean>;
  localStream$!: Observable<MediaStream | null>;
  remoteStream$!: Observable<MediaStream | null>;

  constructor(
  private readonly webRTCService: WebRTCService,
  private readonly signalRService: SignalRService
  ) {}

  ngOnInit(): void {
    this.initializeServices();
  }

  ngOnDestroy(): void {
    this.cleanup();
  }

  private initializeServices(): void {
    // Connect to SignalR
    this.signalRService.connect();

  // Expose observables for async pipe consumption
  this.isConnected$ = this.signalRService.connectionStatus$;
  this.localStream$ = this.webRTCService.localStream$;
  this.remoteStream$ = this.webRTCService.remoteStream$;
  }

  async createSession(): Promise<void> {
    if (!this.userId.trim()) {
      this.errorMessageSubject.next('User ID is required');
      return;
    }

    this.isLoadingSubject.next(true);
    this.loadingMessageSubject.next('Creating session...');

    try {
      const newSessionId = crypto.randomUUID(); // safer than Math.random
      // Ensure SignalR is connected
      await this.signalRService.connect();
      // Register the session on the server
  await this.signalRService.createSession(newSessionId, this.userId); // hub method to persist/announce
  // Complete async setup before switching template (creator is initiator)
  await this.webRTCService.initializePeerConnection(newSessionId, this.userId, true);
  this.currentSessionIdSubject.next(newSessionId);
      this.clearError();
    } catch (error) {
      this.handleError('Failed to create session', error);
    } finally {
  this.isLoadingSubject.next(false);
  this.loadingMessageSubject.next('');
    }
  }

  async joinSession(): Promise<void> {
    if (!this.joinSessionId.trim() || !this.joinUserId.trim()) {
      this.errorMessageSubject.next('Session ID and User ID are required');
      return;
    }

    this.isLoadingSubject.next(true);
    this.loadingMessageSubject.next('Joining session...');

    try {
      const id = this.joinSessionId;
      const uid = this.joinUserId;
  await this.signalRService.joinSession(id, uid);
  // Complete async setup before switching template (joiner is not initiator)
  await this.webRTCService.initializePeerConnection(id, uid, false);
  this.currentSessionIdSubject.next(id);
      this.userId = uid;
  this.clearError();
    } catch (error) {
      this.handleError('Failed to join session', error);
    } finally {
  this.isLoadingSubject.next(false);
  this.loadingMessageSubject.next('');
    }
  }

  leaveSession(): void {
    if (this.currentSessionIdSubject.getValue()) {
      this.webRTCService.disconnect();
      this.currentSessionIdSubject.next('');
      this.joinSessionId = '';
      this.joinUserId = '';
      this.isSharingSubject.next(false);
    }
  }

  async startScreenShare(): Promise<void> {
    try {
  this.isLoadingSubject.next(true);
  this.loadingMessageSubject.next('Starting screen share...');

  await this.webRTCService.startScreenShare();
  this.isSharingSubject.next(true);
  this.clearError();
    } catch (error) {
      this.handleError('Failed to start screen share', error);
    } finally {
  this.isLoadingSubject.next(false);
  this.loadingMessageSubject.next('');
    }
  }

  stopScreenShare(): void {
  this.webRTCService.stopScreenShare();
  this.isSharingSubject.next(false);
  }

  handleError(message: string, error: any): void {
    console.error(message, error);
  this.errorMessageSubject.next(`${message}: ${error.message || error}`);
  }

  clearError(): void {
  this.errorMessageSubject.next('');
  }

  private cleanup(): void {
    this.webRTCService.disconnect();
    this.signalRService.disconnect();
  }
}
