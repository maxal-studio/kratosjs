import { describe, expect, it } from 'vitest';
import { ViewService } from '../src/views/ViewService';

// The rendered page went through String.replace as a replacement string: "$`", "$'" and
// "$&" in a page's own content (user text) spliced parts of the template into the page.
describe('ViewService template substitution', () => {
	it('inserts rendered HTML and head tags as they are', () => {
		const service = Object.create(ViewService.prototype) as any;
		const template = '<html><head><!--kratos-head--></head><body><!--kratos-app--><!--kratos-page--></body></html>';
		const appHtml = "<p>Price: $` and $' and $&</p>";
		const out: string = service.substitute(template, appHtml, '<title>$&</title>', {
			component: 'Home',
			props: {},
			url: '/',
			version: 'v1',
		});
		expect(out).toContain("<p>Price: $` and $' and $&</p>");
		expect(out).toContain('<title>$&</title>');
		expect(out.match(/<html>/g)).toHaveLength(1);
	});
});
