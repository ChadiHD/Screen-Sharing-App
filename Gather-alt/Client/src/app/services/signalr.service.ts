import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { HubConnection, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { MessagePackHubProtocol } from '@microsoft/signalr-protocol-msgpack';

export interface SignalMessage {
  type: 'offer' | 'answer' | 'ice-candidate' | 'join' | 'leave' | 'user-joined' | 'user-left' | 'participants' | 'renegotiate';
  sessionId: string;
  userId: string;
  data?: any;
  userCount?: number;
}

@Injectable({ providedIn: 'root' })
export class SignalRService {
  private hub?: HubConnection;
  private messagesSubject = new Subject<SignalMessage>();
  private connectionStatusSubject = new BehaviorSubject<boolean>(false);
  private joinedSessions = new Map<string, string>(); // sessionId -> userId
  private participantsCountSubject = new BehaviorSubject<number>(1);

  public messages$ = this.messagesSubject.asObservable();
  public connectionStatus$ = this.connectionStatusSubject.asObservable();
  public participantsCount$ = this.participantsCountSubject.asObservable();

  async connect(baseUrl: string = 'https://localhost:7214'): Promise<void> {
    if (this.hub) return; // already connected/connecting

    this.hub = new HubConnectionBuilder()
      .withUrl(`${baseUrl}/hubs/signaling`, { withCredentials: true })
      .withHubProtocol(new MessagePackHubProtocol())
      .withAutomaticReconnect()
      .configureLogging(LogLevel.Information)
      .build();

    this.hub.onreconnecting(() => this.connectionStatusSubject.next(false));
    this.hub.onreconnected(() => {
      this.connectionStatusSubject.next(true);
      this.joinedSessions.forEach((userId, sessionId) => this.hub?.invoke('JoinSession', sessionId, userId));
    });
    this.hub.onclose(() => this.connectionStatusSubject.next(false));

    this.hub.on('SignalReceived', (_from: string, payload: any) => {
      if (payload?.type === 'participants' && typeof payload.userCount === 'number') {
        this.participantsCountSubject.next(payload.userCount);
        return;
      }
      if (payload?.sessionId && payload?.type) {
        this.messagesSubject.next(payload as SignalMessage);
      }
    });

    await this.hub.start();
    this.connectionStatusSubject.next(true);
  }

  disconnect(): void {
    if (!this.hub) return; // not connected
    this.joinedSessions.forEach((_userId, sessionId) => this.hub?.invoke('LeaveSession', sessionId));
    this.hub.stop().finally(() => {
      this.hub = undefined;
      this.connectionStatusSubject.next(false);
      this.participantsCountSubject.next(1);
    });
  }

  async createSession(sessionId: string, userId: string): Promise<boolean> {
    return await this.hub!.invoke<boolean>('CreateSession', sessionId);
  }
  async sessionExists(sessionId: string): Promise<boolean> {
    return await this.hub!.invoke<boolean>('SessionExists', sessionId);
  }

  async joinSession(sessionId: string, userId: string): Promise<void> {
    await this.hub?.invoke('JoinSession', sessionId, userId);
    this.joinedSessions.set(sessionId, userId);
  }

  async leaveSession(sessionId: string): Promise<void> {
    await this.hub?.invoke('LeaveSession', sessionId);
    this.joinedSessions.delete(sessionId);
  }

  async sendSignal(sessionId: string, message: SignalMessage): Promise<void> {
    if (!this.hub) throw new Error('Not connected to SignalR hub');
    message.sessionId = sessionId;
    await this.hub.invoke('SendSignal', sessionId, message);
  }
}
