import { inject, Injectable } from '@angular/core';
import { Socket } from 'ngx-socket-io';
import { Observable } from 'rxjs';

@Injectable({
  providedIn: 'root',
})

export class SignallingService {
constructor(private socket: Socket) {}

getMessages(): Observable<any> {
    return this.socket.fromEvent('message');
  }

sendMessage(message: any): void {
    this.socket.emit('message', message);
  }
}
