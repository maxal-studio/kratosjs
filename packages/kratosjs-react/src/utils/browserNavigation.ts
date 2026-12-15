/** Full-page navigation (kept in its own module so tests can replace it). */
export function navigateTo(url: string): void {
	window.location.assign(url);
}
