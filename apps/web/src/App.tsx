import { Refine } from '@refinedev/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataProvider } from '@/lib/dataProvider';
import { useHashRoute } from '@/lib/router';
import { Layout } from '@/components/layout';
import AI from '@/pages/ai';
import Automations from '@/pages/automations';
import Dashboard from '@/pages/dashboard';
import Hardware from '@/pages/hardware';
import Media from '@/pages/media';
import ProjectEditor from '@/pages/project-editor';
import Projects from '@/pages/projects';
import Record from '@/pages/record';
import Videos from '@/pages/videos';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false },
  },
});

function Router() {
  const { path } = useHashRoute();
  const editor = /^\/projects\/([^/]+)$/.exec(path);

  return (
    <Layout path={path}>
      {editor ? (
        <ProjectEditor key={editor[1]} projectId={editor[1] ?? ''} />
      ) : path === '/projects' ? (
        <Projects />
      ) : path === '/hardware' ? (
        <Hardware />
      ) : path === '/ai' ? (
        <AI />
      ) : path === '/automations' ? (
        <Automations />
      ) : path === '/media' ? (
        <Media />
      ) : path === '/record' ? (
        <Record />
      ) : path === '/videos' ? (
        <Videos />
      ) : (
        <Dashboard />
      )}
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