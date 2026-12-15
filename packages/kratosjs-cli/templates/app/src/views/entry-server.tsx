import { createServerRenderer } from '@maxal_studio/kratosjs-react/server';
// Plugins' Views pages only (`kratosjs.views`): their admin code stays out of this bundle
import { pluginViews } from 'virtual:kratos-views';
import Layout from './Layout';

const pages = import.meta.glob('./pages/**/*.tsx');

export const render = createServerRenderer({ pages, plugins: pluginViews, layout: Layout });
