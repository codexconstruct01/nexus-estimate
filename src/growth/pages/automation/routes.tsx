// Automation area: workflows (list, visual editor, runs), functions, research agents and the template marketplace.
import React from 'react';
import type { PageRoute } from '../../main.tsx';
import { WorkflowsPage } from './workflows.tsx';
import { WorkflowEditorPage } from './workflow-editor.tsx';
import { FunctionsPage, FunctionEditorPage } from './functions.tsx';
import { AgentsPage, AgentEditorPage } from './agents.tsx';
import { TemplatesPage } from './templates.tsx';

export const routes: PageRoute[] = [
  { path: '/workflows', element: <WorkflowsPage /> },
  { path: '/workflows/:id', element: <WorkflowEditorPage /> },
  { path: '/functions', element: <FunctionsPage /> },
  { path: '/functions/:id', element: <FunctionEditorPage /> },
  { path: '/agents', element: <AgentsPage /> },
  { path: '/agents/:id', element: <AgentEditorPage /> },
  { path: '/templates', element: <TemplatesPage /> },
];
