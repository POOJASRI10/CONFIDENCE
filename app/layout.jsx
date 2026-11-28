import './globals.css';
import './platform.css';
import './deepfake.css';

export const metadata = {
  title: 'Presence | Identity defense platform',
  description: 'Modular digital onboarding verification with adaptive liveness evidence'
};

export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
