import { ActionHandler } from './Action';
import { BulkActionHandler } from './BulkAction';

/**
 * Global registry of inline action handlers by bare name.
 *
 * @deprecated Core never reads it (names would collide across resources): the action endpoint
 * runs a resource's static `actions()` handler, else the inline `Action.action()` handler of
 * that resource's table. Kept for compatibility; to be removed in a later major.
 */
class ActionRegistryClass {
	private handlers: Map<string, ActionHandler | BulkActionHandler> = new Map();

	/**
	 * Register an action handler
	 */
	registerAction(name: string, handler: ActionHandler | BulkActionHandler): void {
		this.handlers.set(name, handler);
	}

	/**
	 * Get an action handler by name
	 */
	getActionHandler(name: string): ActionHandler | BulkActionHandler | undefined {
		return this.handlers.get(name);
	}

	/**
	 * Check if an action handler exists
	 */
	hasActionHandler(name: string): boolean {
		return this.handlers.has(name);
	}

	/**
	 * Remove an action handler
	 */
	unregisterAction(name: string): void {
		this.handlers.delete(name);
	}

	/**
	 * Clear all action handlers
	 */
	clear(): void {
		this.handlers.clear();
	}

	/**
	 * Get all registered action names
	 */
	getRegisteredActions(): string[] {
		return Array.from(this.handlers.keys());
	}
}

// Export singleton instance
export const ActionRegistry = new ActionRegistryClass();
