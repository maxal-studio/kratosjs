import { hydrateViewsApp } from '@maxal_studio/kratosjs-react/views';
// Plugins' Views pages only (`kratosjs.views`): their admin code stays out of this bundle
import { pluginViews } from 'virtual:kratos-views';
import Layout from './Layout';

// Every file under ./pages is a view component, keyed by path (e.g. 'blog/Show').
const pages = import.meta.glob('./pages/**/*.tsx');

hydrateViewsApp({ pages, plugins: pluginViews, layout: Layout });
