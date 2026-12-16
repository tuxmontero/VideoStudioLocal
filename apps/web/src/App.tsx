import { Refine } from '@refinedev/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataProvider } from '@/lib/dataProvider';
import Dashboard from '@/pages/dashboard';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false },
  },
});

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
        <Dashboard />
      </Refine>
    </QueryClientProvider>
  );
}