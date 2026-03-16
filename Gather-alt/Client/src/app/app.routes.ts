import { Routes } from '@angular/router';
import { ScreenShareComponent } from './components/session-authentication/screen-share.component';

export const routes: Routes = [
  { path: '', component: ScreenShareComponent },
  { path: '**', redirectTo: '' }
];
