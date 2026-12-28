import React, { useCallback, useEffect, useState } from 'react';
import { CameraView } from './views/CameraView';
import { GalleryView } from './views/GalleryView';
import { AdminView } from './views/AdminView';

function normalizeRoute(pathname: string): '/' | '/c' | '/gallery' | '/admin' {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/gallery' || clean === '/pov') return '/gallery';
  if (clean === '/admin' || clean === '/couple') return '/admin';
  if (clean === '/c' || clean === '/camera') return '/c';
  return '/';
}

export const App: React.FC = () => {
  const [route, setRoute] = useState<'/' | '/c' | '/gallery' | '/admin'>(() =>
    normalizeRoute(window.location.pathname)
  );

  const navigate = useCallback((path: string) => {
    const next = normalizeRoute(path);
    if (window.location.pathname !== next) {
      window.history.pushState({}, '', next);
    }
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onPop = () => {
      setRoute(normalizeRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (route === '/gallery') {
    return <GalleryView onNavigate={navigate} />;
  }
  if (route === '/admin') {
    return <AdminView onNavigate={navigate} />;
  }
  // Both '/' and '/c' open straight into the 10-shot smartphone camera!
  return <CameraView onNavigate={navigate} />;
};

export default App;
