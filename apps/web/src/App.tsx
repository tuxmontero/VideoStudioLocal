import { Refine } from '@refinedev/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataProvider } from '@/lib/dataProvider';
import { useHashRoute } from '@/lib/router';
import { Layout } from '@/components/layout';
import Dashboard from '@/pages/dashboard';
import Hardware from '@/pages/hardware';
import Videos from '@/pages/videos';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false },
  },
});

function Router() {
  const { path } = useHashRoute();
  return (
    <Layout path={path}>
      {path === '/hardware' ? <Hardware /> : path === '/videos' ? <Videos /> : <Dashboard />}
    </Layout>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Refine
        dataProvider={dataProvider}
        options={{
          syncWithLocation: false,
          warnWhenUnsavedChanges: true,
          projectId: 'videostudio-local',
        }}
      >
        <Router />
      </Refine>
    </QueryClientProvider>
  );
}