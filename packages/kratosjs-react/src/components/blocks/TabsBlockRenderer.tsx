import React, { useId, useState } from 'react';
import { BlockRenderer } from './BlockRenderer';
import { Icon } from '../utils/Icon';
import { cn } from '../../utils/classNames';
import { tabListKeys } from '../../utils/tabListKeys';

export interface TabsBlockRendererProps {
	block: any;
	blockData?: Record<string, any>;
	apiBaseUrl?: string;
}

export function TabsBlockRenderer({ block, blockData, apiBaseUrl }: TabsBlockRendererProps) {
	const [activeTab, setActiveTab] = useState(block.defaultTab || 0);
	const id = useId();

	return (
		<>
			{/* Tab Headers */}
			<div
				role="tablist"
				onKeyDown={tabListKeys}
				className="flex border-b border-border mb-4 overflow-x-auto overflow-y-hidden">
				{block.tabs.map((tab: any, index: number) => (
					<button
						key={index}
						type="button"
						role="tab"
						id={`${id}tab${index}`}
						aria-selected={activeTab === index}
						aria-controls={activeTab === index ? `${id}panel` : undefined}
						tabIndex={activeTab === index ? 0 : -1}
						onClick={() => setActiveTab(index)}
						className={cn(
							'px-4 py-2 font-medium text-sm transition-colors whitespace-nowrap',
							'border-b-2 -mb-px',
							'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
							activeTab === index
								? 'border-accent text-accent-text'
								: 'border-transparent text-fg-secondary hover:text-fg',
						)}>
						{tab.icon && (
							<span className="inline-flex items-center gap-2">
								<Icon name={tab.icon} className="w-4 h-4" />
								{tab.label}
							</span>
						)}
						{!tab.icon && tab.label}
					</button>
				))}
			</div>

			{/* Tab Content */}
			<div role="tabpanel" id={`${id}panel`} aria-labelledby={`${id}tab${activeTab}`}>
				{block.tabs[activeTab]?.blocks.map((nestedBlock: any, index: number) => (
					<BlockRenderer key={index} block={nestedBlock} blockData={blockData} apiBaseUrl={apiBaseUrl} />
				))}
			</div>
		</>
	);
}
