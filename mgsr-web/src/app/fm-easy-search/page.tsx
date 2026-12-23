'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import MenFmEasySearch from '@/components/MenFmEasySearch';
import BritLoader from '@/components/BritLoader';

export default function FmEasySearchPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [user, loading, router]);

  if (loading || !user) return <BritLoader fullPage={true} />;
  return <MenFmEasySearch />;
}
