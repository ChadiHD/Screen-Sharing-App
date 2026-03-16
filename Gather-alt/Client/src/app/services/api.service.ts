import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface SessionResponse {
  sessionId: string;
  message: string;
}

export interface JoinSessionRequest {
  sessionId: string;
  userId: string;
}

export interface SignalRequest {
  sessionId: string;
  userId: string;
  type: string;
  data: any;
}

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private readonly BASE_URL = 'https://localhost:7214/api'; // Adjust URL as needed

  constructor(private http: HttpClient) {}

  createSession(userId: string): Observable<SessionResponse> {
    return this.http.post<SessionResponse>(`${this.BASE_URL}/create`, { userId });
  }

  joinSession(request: JoinSessionRequest): Observable<any> {
    return this.http.post(`${this.BASE_URL}/join`, request);
  }

  sendSignal(request: SignalRequest): Observable<any> {
    return this.http.post(`${this.BASE_URL}/signal`, request);
  }

  getSignals(sessionId: string): Observable<any[]> {
    return this.http.get<any[]>(`${this.BASE_URL}/signals/${sessionId}`);
  }
}
