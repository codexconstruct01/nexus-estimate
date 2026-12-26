import React from 'react';
import type { PageRoute } from '../../main.tsx';
import { TablesBrowser } from './browser.tsx';
import { TablePage } from './grid.tsx';

export const routes: PageRoute[] = [
  { path: '/tables', element: <TablesBrowser /> },
  { path: '/tables/:id', element: <TablePage /> },
];
