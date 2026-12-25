import { App, Modal, Notice, Setting } from 'obsidian';
import type { SidebarOrganizerPlugin } from './main';
import type { CustomGroup, SidebarAction } from './types';
import { createTranslator } from './i18n';
import { getObsidianLocale } from './locale';
import { setSvgContent } from './sidebar';

export class SimpleGroupModal extends Modal {
	plugin: SidebarOrganizerPlugin;
	existingGroup: CustomGroup | null;
	onSave: () => void;

	/** 已选功能的 actionId，数组顺序即分组内显示顺序（也是弹出菜单顺序） */
	private selectedActions: string[] = [];
	private groupName = '';
	private groupIcon = '';

	private allActions: SidebarAction[] = [];
	private availableContainer!: HTMLElement;
	private selectedContainer!: HTMLElement;
	private searchInput!: HTMLInputElement;
	private searchEmptyEl!: HTMLElement;
	private nameInput!: HTMLInputElement;
	private iconInput!: HTMLTextAreaElement;
	private previewEl!: HTMLElement;

	private draggedActionId: string | null = null;
	private dropTarget: { id: string; after: boolean } | null = null;

	private t = createTranslator(
		() => this.plugin.settings,
		() => getObsidianLocale(this.app)
	);

	constructor(
		app: App,
		plugin: SidebarOrganizerPlugin,
		onSave: () => void,
		existingGroup: CustomGroup | null = null
	) {
		super(app);
		this.plugin = plugin;
		this.onSave = onSave;
		this.existingGroup = existingGroup;

		if (existingGroup) {
			this.groupName = existingGroup.name;
			this.groupIcon = existingGroup.icon || '';
		}
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.allActions = this.plugin.getAllActions();
		if (this.existingGroup) {
			// 旧数据可能保存着失效/旧格式 id：先解析为当前规范 id，避免保存时把旧 id 写回；
			// 解析结果保留已存储顺序，作为初始排序
			this.selectedActions = this.plugin.resolveActionIdsForCurrentActions(
				this.allActions,
				this.existingGroup.actionIds
			);
		} else {
			this.selectedActions = [];
		}
		this.renderStep1();
	}

	private renderStep1() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl)
			.setName(this.existingGroup ? `${this.t('editGroupTitle')} - ${this.t('selectFunctions')}` : `${this.t('createGroupTitle')} - ${this.t('selectFunctions')}`)
			.setHeading();
		contentEl.createEl('p', {
			text: this.t('selectFunctionsDesc'),
			cls: 'sidebar-organizer-hint'
		});

		// 获取已分配到其他分组的 actionIds（先解析旧格式 id 到当前 action，避免误判可用性）
		const assignedElsewhere = new Set<string>();
		this.plugin.settings.customGroups.forEach(g => {
			if (this.existingGroup && g.id === this.existingGroup.id) return;
			this.plugin.resolveActionIdsForCurrentActions(this.allActions, g.actionIds)
				.forEach(id => assignedElsewhere.add(id));
		});

		// 按插件分组归类功能
		const pluginGroups = new Map<string, SidebarAction[]>();
		for (const action of this.allActions) {
			const isAssignedElsewhere = assignedElsewhere.has(action.actionId);
			const isSelected = this.selectedActions.includes(action.actionId);
			if (isAssignedElsewhere && !isSelected) continue;

			if (!pluginGroups.has(action.pluginName)) {
				pluginGroups.set(action.pluginName, []);
			}
			pluginGroups.get(action.pluginName)!.push(action);
		}

		// 两列布局
		const container = contentEl.createDiv('simple-group-container');

		// 左侧：所有可用功能
		const leftPanel = container.createDiv('panel-left');
		new Setting(leftPanel)
			.setName(this.t('availableFunctions'))
			.setHeading();

		const searchWrap = leftPanel.createDiv('sidebar-organizer-search');
		this.searchInput = searchWrap.createEl('input', {
			cls: 'sidebar-organizer-search-input',
			attr: {
				type: 'search',
				placeholder: this.t('searchPlaceholder'),
				'aria-label': this.t('searchPlaceholder')
			}
		});
		this.searchInput.addEventListener('input', () => this.applyActionFilter());
		this.searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Escape' && this.searchInput.value) {
				e.stopPropagation();
				this.searchInput.value = '';
				this.applyActionFilter();
			}
		});

		this.availableContainer = leftPanel.createDiv('actions-list');

		for (const [pluginName, actions] of pluginGroups) {
			const groupEl = this.availableContainer.createDiv('action-group');
			groupEl.setAttribute('data-search-group', pluginName.toLowerCase());

			const groupActions = groupEl.createDiv('group-actions');

			const groupHeader = groupEl.createDiv('action-group-header');
			const allSelected = actions.every(a => this.selectedActions.includes(a.actionId));
			if (allSelected && actions.length > 0) {
				groupHeader.classList.add('all-selected');
			}

			groupHeader.createSpan('group-title').textContent = `${pluginName} (${actions.length})`;
			groupHeader.createSpan('select-all-hint').textContent = this.t('clickSelectAll');

			groupHeader.addEventListener('click', (e) => {
				e.stopPropagation();
				// 搜索过滤时只对当前可见的匹配项全选/取消，避免误选被隐藏的按钮
				const filtering = this.searchInput.value.trim() !== '';
				const scope = filtering
					? actions.filter(a => {
						const itemEl = Array.from(groupActions.querySelectorAll('.action-item-draggable'))
							.find(el => el.getAttribute('data-action-id') === a.actionId) as HTMLElement | undefined;
						return !itemEl || itemEl.style.display !== 'none';
					})
					: actions;
				if (scope.length === 0) return;

				const allInGroup = scope.every(a => this.selectedActions.includes(a.actionId));
				if (allInGroup) {
					const removeIds = new Set(scope.map(a => a.actionId));
					this.selectedActions = this.selectedActions.filter(id => !removeIds.has(id));
				} else {
					scope.forEach(a => {
						if (!this.selectedActions.includes(a.actionId)) this.selectedActions.push(a.actionId);
					});
				}
				// Toggle items in-place instead of full re-render (avoids scroll jump)
				groupActions.querySelectorAll('.action-item-draggable').forEach(el => {
					const aid = el.getAttribute('data-action-id');
					if (aid && this.selectedActions.includes(aid)) {
						el.classList.add('in-group');
					} else {
						el.classList.remove('in-group');
					}
				});
				groupHeader.classList.toggle('all-selected', actions.every(a => this.selectedActions.includes(a.actionId)));
				this.updateSelectedList();
			});

			for (const action of actions) {
				const isSelected = this.selectedActions.includes(action.actionId);

				const itemEl = groupActions.createDiv('action-item-draggable');
				itemEl.setAttribute('data-action-id', action.actionId);
				itemEl.setAttribute('data-search-name', action.actionName.toLowerCase());
				if (isSelected) itemEl.classList.add('in-group');

				const iconSpan = itemEl.createSpan('item-icon');
				setSvgContent(iconSpan, action.icon);

				const nameSpan = itemEl.createSpan('item-name');
				nameSpan.textContent = action.actionName;

				itemEl.addEventListener('click', (e) => {
					e.stopPropagation();
					if (this.selectedActions.includes(action.actionId)) {
						this.selectedActions = this.selectedActions.filter(id => id !== action.actionId);
						itemEl.classList.remove('in-group');
					} else {
						this.selectedActions.push(action.actionId);
						itemEl.classList.add('in-group');
					}
					this.updateSelectedList();
					const allNowSelected = actions.every(a => this.selectedActions.includes(a.actionId));
					if (allNowSelected) {
						groupHeader.classList.add('all-selected');
					} else {
						groupHeader.classList.remove('all-selected');
					}
				});
			}
		}

		this.searchEmptyEl = leftPanel.createDiv('search-empty-hint');
		this.searchEmptyEl.textContent = this.t('searchNoResult');
		this.searchEmptyEl.style.display = 'none';

		// 右侧：已选择的功能
		const rightPanel = container.createDiv('panel-right');
		new Setting(rightPanel)
			.setName(this.t('groupFunctions'))
			.setHeading();
		rightPanel.createEl('p', {
			text: this.t('reorderHint'),
			cls: 'sidebar-organizer-hint reorder-hint'
		});

		this.selectedContainer = rightPanel.createDiv('actions-list selected-list');
		// 拖到列表空白处时也允许放置（使用最近一次 dragover 记录的插入点）
		this.selectedContainer.addEventListener('dragover', (e: DragEvent) => {
			if (!this.draggedActionId) return;
			e.preventDefault();
			if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
		});
		this.selectedContainer.addEventListener('drop', (e: DragEvent) => {
			const draggedId = this.draggedActionId;
			const target = this.dropTarget;
			if (!draggedId) return;
			e.preventDefault();
			this.draggedActionId = null;
			this.dropTarget = null;
			this.clearDropIndicators();
			if (target && target.id !== draggedId) {
				this.moveActionRelative(draggedId, target.id, target.after);
				this.updateSelectedList();
			}
		});
		this.updateSelectedList();

		// 按钮
		const buttonContainer = contentEl.createDiv('modal-button-container');

		buttonContainer.createEl('button', { text: this.t('cancel') })
			.addEventListener('click', () => this.close());

		buttonContainer.createEl('button', { text: this.t('nextStep'), cls: 'mod-cta' })
			.addEventListener('click', () => {
				if (this.selectedActions.length === 0) {
					new Notice(this.t('pleaseSelectOne'));
					return;
				}
				this.renderStep2();
			});
	}

	/** 按搜索框关键词过滤左侧可用功能（匹配按钮名或插件分组名） */
	private applyActionFilter() {
		if (!this.availableContainer || !this.searchInput) return;
		const query = this.searchInput.value.trim().toLowerCase();
		let anyVisible = false;
		this.availableContainer.querySelectorAll('.action-group').forEach(groupEl => {
			const groupName = groupEl.getAttribute('data-search-group') || '';
			const groupMatches = query !== '' && groupName.includes(query);
			let groupHasVisible = false;
			groupEl.querySelectorAll('.action-item-draggable').forEach(itemEl => {
				const name = itemEl.getAttribute('data-search-name') || '';
				const show = !query || groupMatches || name.includes(query);
				(itemEl as HTMLElement).style.display = show ? '' : 'none';
				if (show) groupHasVisible = true;
			});
			(groupEl as HTMLElement).style.display = groupHasVisible ? '' : 'none';
			if (groupHasVisible) anyVisible = true;
		});
		if (this.searchEmptyEl) {
			this.searchEmptyEl.style.display = query && !anyVisible ? '' : 'none';
		}
	}

	/** 把 draggedId 移动到 targetId 之前（after=false）或之后（after=true） */
	private moveActionRelative(draggedId: string, targetId: string, after: boolean) {
		const from = this.selectedActions.indexOf(draggedId);
		if (from < 0 || draggedId === targetId) return;
		this.selectedActions.splice(from, 1);
		const targetIdx = this.selectedActions.indexOf(targetId);
		if (targetIdx < 0) {
			this.selectedActions.splice(from, 0, draggedId);
			return;
		}
		this.selectedActions.splice(after ? targetIdx + 1 : targetIdx, 0, draggedId);
	}

	/** 上/下移一位（delta = -1 或 1），只在可见的已解析功能之间移动 */
	private moveActionByOffset(id: string, delta: number, visibleIds: string[]): boolean {
		const from = visibleIds.indexOf(id);
		const to = from + delta;
		if (from < 0 || to < 0 || to >= visibleIds.length) return false;
		this.moveActionRelative(id, visibleIds[to]!, delta > 0);
		return true;
	}

	private clearDropIndicators() {
		if (!this.selectedContainer) return;
		this.selectedContainer.querySelectorAll('.drop-before, .drop-after').forEach(el => {
			el.classList.remove('drop-before', 'drop-after');
		});
	}

	private updateSelectedList() {
		const scrollTop = this.selectedContainer.scrollTop;
		this.selectedContainer.empty();
		this.dropTarget = null;

		// 按 selectedActions 的顺序取可见 action；解析不到的旧 id 仍保留在数组中，保存时原样写回
		const actionById = new Map<string, SidebarAction>();
		for (const a of this.allActions) actionById.set(a.actionId, a);
		const visibleIds = this.selectedActions.filter(id => actionById.has(id));

		if (visibleIds.length === 0) {
			this.selectedContainer.createEl('p', {
				text: this.t('clickToAdd'),
				cls: 'empty-hint'
			});
			return;
		}

		visibleIds.forEach((id, index) => {
			const action = actionById.get(id)!;
			const itemEl = this.selectedContainer.createDiv('selected-action-item');
			itemEl.setAttribute('data-action-id', id);
			itemEl.setAttribute('draggable', 'true');
			itemEl.setAttribute('title', this.t('dragToReorder'));

			const handle = itemEl.createSpan('drag-handle');
			handle.textContent = '\u2261';
			handle.setAttribute('aria-hidden', 'true');

			const iconSpan = itemEl.createSpan('item-icon');
			setSvgContent(iconSpan, action.icon);

			const nameSpan = itemEl.createSpan('item-name');
			nameSpan.textContent = action.actionName;

			const controls = itemEl.createSpan('item-controls');

			const upBtn = controls.createSpan('move-btn move-up');
			upBtn.textContent = '\u2191';
			upBtn.setAttribute('aria-label', this.t('moveUp'));
			upBtn.setAttribute('title', this.t('moveUp'));
			if (index === 0) upBtn.classList.add('is-disabled');
			upBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				if (this.moveActionByOffset(id, -1, visibleIds)) this.updateSelectedList();
			});

			const downBtn = controls.createSpan('move-btn move-down');
			downBtn.textContent = '\u2193';
			downBtn.setAttribute('aria-label', this.t('moveDown'));
			downBtn.setAttribute('title', this.t('moveDown'));
			if (index === visibleIds.length - 1) downBtn.classList.add('is-disabled');
			downBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				if (this.moveActionByOffset(id, 1, visibleIds)) this.updateSelectedList();
			});

			const removeBtn = itemEl.createSpan('remove-btn');
			removeBtn.textContent = '\u00D7';
			removeBtn.setAttribute('title', this.t('removeAction'));
			removeBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				this.selectedActions = this.selectedActions.filter(x => x !== id);
				this.updateSelectedList();
				// Sync: update left panel using data-action-id instead of name matching
				this.availableContainer.querySelectorAll('.action-item-draggable').forEach(el => {
					if (el.getAttribute('data-action-id') === id) {
						el.classList.remove('in-group');
					}
				});
				// Sync: update each group header's all-selected state
				this.availableContainer.querySelectorAll('.action-group-header').forEach(header => {
					const parent = header.closest('.action-group');
					if (!parent) return;
					const items = parent.querySelectorAll('.action-item-draggable');
					const allSelected = Array.from(items).every(el =>
						this.selectedActions.includes(el.getAttribute('data-action-id') || '')
					);
					header.classList.toggle('all-selected', allSelected);
				});
			});

			// ---- 拖拽排序 ----
			itemEl.addEventListener('dragstart', (e: DragEvent) => {
				this.draggedActionId = id;
				itemEl.classList.add('dragging');
				if (e.dataTransfer) {
					e.dataTransfer.effectAllowed = 'move';
					try {
						e.dataTransfer.setData('text/plain', id);
					} catch {
						// 某些环境不允许写 dataTransfer，忽略即可
					}
				}
			});
			itemEl.addEventListener('dragend', () => {
				this.draggedActionId = null;
				this.dropTarget = null;
				itemEl.classList.remove('dragging');
				this.clearDropIndicators();
			});
			itemEl.addEventListener('dragover', (e: DragEvent) => {
				if (!this.draggedActionId) return;
				e.preventDefault();
				if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
				if (this.draggedActionId === id) {
					this.clearDropIndicators();
					this.dropTarget = null;
					return;
				}
				const rect = itemEl.getBoundingClientRect();
				const after = e.clientY > rect.top + rect.height / 2;
				this.clearDropIndicators();
				itemEl.classList.add(after ? 'drop-after' : 'drop-before');
				this.dropTarget = { id, after };
			});
			itemEl.addEventListener('drop', (e: DragEvent) => {
				const draggedId = this.draggedActionId;
				const target = this.dropTarget;
				if (!draggedId) return;
				e.preventDefault();
				e.stopPropagation();
				this.draggedActionId = null;
				this.dropTarget = null;
				itemEl.classList.remove('dragging');
				this.clearDropIndicators();
				if (target && target.id !== draggedId) {
					this.moveActionRelative(draggedId, target.id, target.after);
					this.updateSelectedList();
				}
			});
		});

		this.selectedContainer.scrollTop = scrollTop;
	}

	private renderStep2() {
		const { contentEl } = this;
		contentEl.empty();

		new Setting(contentEl)
			.setName(this.existingGroup ? `${this.t('editGroupTitle')} - ${this.t('setNameAndIcon')}` : `${this.t('createGroupTitle')} - ${this.t('setNameAndIcon')}`)
			.setHeading();

		new Setting(contentEl)
			.setName(this.t('groupName'))
			.setDesc(this.t('groupNameDesc'))
			.addText(text => {
				this.nameInput = text.inputEl;
				text.setPlaceholder(this.t('groupNamePlaceholder'));
				text.setValue(this.groupName);
				text.onChange(value => {
					this.groupName = value;
				});
			});

		new Setting(contentEl)
			.setName(this.t('customIcon'))
			.setHeading();

		const iconSection = contentEl.createDiv('icon-section');

		this.previewEl = iconSection.createDiv('icon-preview-small');
		this.updatePreview();

		const inputSection = iconSection.createDiv('icon-input-section');
		this.iconInput = inputSection.createEl('textarea', {
			attr: {
				placeholder: this.t('svgPlaceholder'),
				rows: '4',
				class: 'svg-input-small'
			}
		});
		this.iconInput.value = this.groupIcon;

		this.iconInput.addEventListener('input', () => {
			this.groupIcon = this.iconInput.value;
			this.updatePreview();
		});

		const examplesSection = contentEl.createDiv('icon-examples');
		examplesSection.createEl('span', { text: this.t('examples') });

		const examples = [
			{ name: this.t('folder'), svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>' },
			{ name: this.t('star'), svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>' },
			{ name: this.t('grid'), svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>' }
		];

		for (const example of examples) {
			examplesSection.createEl('button', { text: example.name })
				.addEventListener('click', () => {
					this.iconInput.value = example.svg;
					this.groupIcon = example.svg;
					this.updatePreview();
				});
		}

		const buttonContainer = contentEl.createDiv('modal-button-container');

		buttonContainer.createEl('button', { text: this.t('previousStep') })
			.addEventListener('click', () => this.renderStep1());

		buttonContainer.createEl('button', { text: this.t('cancel') })
			.addEventListener('click', () => this.close());

		buttonContainer.createEl('button', { text: this.t('save'), cls: 'mod-cta' })
			.addEventListener('click', () => {
				void (async () => {
					const name = this.nameInput.value.trim();
					if (!name) {
						new Notice(this.t('pleaseEnterName'));
						return;
					}

					if (this.selectedActions.length === 0) {
						new Notice(this.t('pleaseSelectOne'));
						return;
					}

					if (this.existingGroup) {
						const group = this.plugin.settings.customGroups.find(g => g.id === this.existingGroup!.id);
						if (group) {
							group.name = name;
							group.icon = this.groupIcon.trim();
							// 保存界面上的顺序，弹出菜单按此顺序展示
							group.actionIds = this.selectedActions.slice();
						} else {
							const newGroup: CustomGroup = {
								id: `custom-${Date.now()}`,
								name,
								icon: this.groupIcon.trim(),
								actionIds: this.selectedActions.slice(),
								order: this.plugin.settings.customGroups.length
							};
							this.plugin.settings.customGroups.push(newGroup);
						}
					} else {
						const newGroup: CustomGroup = {
							id: `custom-${Date.now()}`,
							name,
							icon: this.groupIcon.trim(),
							actionIds: this.selectedActions.slice(),
							order: this.plugin.settings.customGroups.length
						};
						this.plugin.settings.customGroups.push(newGroup);
					}

					await this.plugin.saveSettings();
					this.close();
					this.onSave();
					new Notice(this.existingGroup ? this.t('groupUpdated') : this.t('groupCreated'));
				})();
			});
	}

	private updatePreview() {
		setSvgContent(this.previewEl, this.groupIcon);

		if (!this.groupIcon || !this.groupIcon.includes('<svg')) {
			this.previewEl.createEl('span', {
				text: this.t('default'),
				cls: 'default-icon-hint'
			});
		}
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
