import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  buildDiagnostics,
  daysSince,
  FlagsmithClient,
  isUniformlyDisabled,
  isUniformlyEnabled,
  loadConfig,
  NormalizedFeature,
  ProjectSnapshot,
  reapFlagInSource,
  scanSourceForFlags,
} from '@flaglens/core';

const SUPPORTED_LANGUAGES = [
  { language: 'typescript' },
  { language: 'typescriptreact' },
  { language: 'javascript' },
  { language: 'javascriptreact' },
];

interface ToggleArgs {
  flagName: string;
  envName?: string;
}

class FlagTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly contextValue: string,
    public readonly feature?: NormalizedFeature,
    public readonly envName?: string
  ) {
    super(label, collapsibleState);
  }
}

class FlagLensStateManager {
  private client: FlagsmithClient | null = null;
  private snapshot: ProjectSnapshot | null = null;
  private staleAfterDays = 14;
  private defaultEnvironment = 'Development';
  private readonly onDidUpdateEmitter = new vscode.EventEmitter<void>();
  public readonly onDidUpdate = this.onDidUpdateEmitter.event;

  private getWorkspaceRoot(): string {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (folder) return folder;

    const activeDoc = vscode.window.activeTextEditor?.document;
    if (activeDoc && activeDoc.uri.scheme === 'file') {
      return path.dirname(activeDoc.uri.fsPath);
    }

    const anyFileDoc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file');
    if (anyFileDoc) {
      return path.dirname(anyFileDoc.uri.fsPath);
    }

    return process.cwd();
  }

  public getDefaultEnvironment(): string {
    return this.defaultEnvironment;
  }

  public getStaleAfterDays(): number {
    return this.staleAfterDays;
  }

  public getSnapshot(): ProjectSnapshot | null {
    return this.snapshot;
  }

  public async ensureSnapshot(forceRefresh = false): Promise<ProjectSnapshot | null> {
    if (!forceRefresh && this.snapshot) {
      return this.snapshot;
    }

    const root = this.getWorkspaceRoot();
    const fileConfig = loadConfig(root);
    const vsConfig = vscode.workspace.getConfiguration('flaglens');

    const baseUrl = vsConfig.get<string>('baseUrl') || fileConfig.baseUrl;
    const apiKey = vsConfig.get<string>('apiKey') || fileConfig.apiKey;
    const projectId = vsConfig.get<number>('projectId') || fileConfig.projectId;
    this.defaultEnvironment = vsConfig.get<string>('defaultEnvironment') || 'Development';
    this.staleAfterDays = vsConfig.get<number>('staleAfterDays') ?? fileConfig.staleAfterDays;

    if (!apiKey || !projectId) {
      return null;
    }

    this.client = new FlagsmithClient({
      baseUrl,
      apiKey,
      projectId,
      cacheTtlMs: 30_000,
    });

    this.snapshot = await this.client.getProjectSnapshot(forceRefresh);
    this.onDidUpdateEmitter.fire();
    return this.snapshot;
  }

  public async toggleFlag(flagName: string, envName?: string): Promise<{ envName: string; enabled: boolean } | null> {
    const snapshot = await this.ensureSnapshot(false);
    if (!snapshot || !this.client) return null;

    const feature = snapshot.features.find((f) => f.name === flagName);
    if (!feature) {
      throw new Error(`Flag "${flagName}" not found in Flagsmith.`);
    }

    let targetEnv = envName;
    if (!targetEnv) {
      const envNames = Object.keys(feature.environments);
      targetEnv =
        envNames.find((e) => e.toLowerCase() === this.defaultEnvironment.toLowerCase()) ||
        (await vscode.window.showQuickPick(envNames, {
          placeHolder: `Select environment to toggle "${flagName}"`,
        }));
    }
    if (!targetEnv) return null;

    const envState = Object.values(feature.environments).find(
      (e) => e.envName.toLowerCase() === targetEnv!.toLowerCase()
    );
    if (!envState) {
      throw new Error(`Environment "${targetEnv}" not found for flag "${flagName}".`);
    }

    const nextEnabled = !envState.enabled;
    await this.client.toggleFlag({
      envKey: envState.envKey,
      featureId: feature.id,
      featureStateId: envState.featureStateId,
      enabled: nextEnabled,
      useV2Versioning: envState.useV2Versioning,
    });

    await this.ensureSnapshot(true);
    return { envName: envState.envName, enabled: nextEnabled };
  }
}

class FlagLensTreeProvider implements vscode.TreeDataProvider<FlagTreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<FlagTreeItem | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly state: FlagLensStateManager) {
    this.state.onDidUpdate(() => this._onDidChangeTreeData.fire());
  }

  public getTreeItem(element: FlagTreeItem): vscode.TreeItem {
    return element;
  }

  public async getChildren(element?: FlagTreeItem): Promise<FlagTreeItem[]> {
    const snapshot = await this.state.ensureSnapshot(false);
    if (!snapshot) {
      return [
        new FlagTreeItem(
          'Configure .env or FlagLens settings',
          vscode.TreeItemCollapsibleState.None,
          'empty'
        ),
      ];
    }

    if (!element) {
      return snapshot.features.map((feature) => {
        const item = new FlagTreeItem(
          feature.name,
          vscode.TreeItemCollapsibleState.Expanded,
          'flag',
          feature
        );
        item.description = feature.type;
        item.iconPath = new vscode.ThemeIcon(
          isUniformlyEnabled(feature) ? 'pass-filled' : 'beaker'
        );
        return item;
      });
    }

    if (element.feature) {
      return Object.values(element.feature.environments).map((env) => {
        const item = new FlagTreeItem(
          `${env.envName}: ${env.enabled ? 'ON' : 'OFF'}`,
          vscode.TreeItemCollapsibleState.None,
          'flagEnv',
          element.feature,
          env.envName
        );
        item.iconPath = new vscode.ThemeIcon(
          env.enabled ? 'circle-filled' : 'circle-outline',
          env.enabled
            ? new vscode.ThemeColor('testing.iconPassed')
            : new vscode.ThemeColor('testing.iconFailed')
        );
        if (env.isJsonValue && env.rawValue) {
          item.description = String(env.rawValue).slice(0, 40);
        } else if (env.variations.length > 0) {
          item.description = env.variations.map((v) => `${String(v.value)} (${v.percentage}%)`).join(' / ');
        }
        return item;
      });
    }

    return [];
  }
}

class FlagLensCodeLensProvider implements vscode.CodeLensProvider {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

  constructor(private readonly state: FlagLensStateManager) {
    this.state.onDidUpdate(() => this._onDidChangeCodeLenses.fire());
  }

  public async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const snapshot = await this.state.ensureSnapshot(false);
    if (!snapshot) return [];

    const refs = scanSourceForFlags(document.getText(), document.uri.fsPath);
    const lenses: vscode.CodeLens[] = [];
    const defaultEnv = this.state.getDefaultEnvironment();

    for (const ref of refs) {
      const range = new vscode.Range(ref.line - 1, 0, ref.line - 1, 0);
      const feature = snapshot.features.find((f) => f.name === ref.flagName);

      if (!feature) {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(error) FlagLens: Unknown flag "${ref.flagName}"`,
            command: 'flaglens.refresh',
          })
        );
        continue;
      }

      const envBadges = Object.values(feature.environments)
        .map((e) => `${e.envName}: ${e.enabled ? 'ON' : 'OFF'}`)
        .join(' | ');

      lenses.push(
        new vscode.CodeLens(range, {
          title: `$(flag) ${envBadges}`,
          command: 'flaglens.refresh',
        })
      );

      const targetEnv =
        Object.values(feature.environments).find(
          (e) => e.envName.toLowerCase() === defaultEnv.toLowerCase()
        ) || Object.values(feature.environments)[0];

      if (targetEnv) {
        const args: ToggleArgs = { flagName: feature.name, envName: targetEnv.envName };
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(sync) Toggle in ${targetEnv.envName}`,
            command: 'flaglens.toggleFlag',
            arguments: [args],
          })
        );
      }

      if (isUniformlyEnabled(feature) || isUniformlyDisabled(feature)) {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(trash) Prune Flag`,
            command: 'flaglens.reapFlag',
            arguments: [{ flagName: feature.name }],
          })
        );
      }
    }

    return lenses;
  }
}

class FlagLensHoverProvider implements vscode.HoverProvider {
  constructor(private readonly state: FlagLensStateManager) {}

  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Hover | null> {
    const snapshot = await this.state.ensureSnapshot(false);
    if (!snapshot) return null;

    const refs = scanSourceForFlags(document.getText(), document.uri.fsPath);
    const offset = document.offsetAt(position);
    const match = refs.find((r) => offset >= r.argStartOffset && offset <= r.argEndOffset);
    if (!match) return null;

    const feature = snapshot.features.find((f) => f.name === match.flagName);
    if (!feature) {
      return new vscode.Hover(
        new vscode.MarkdownString(
          `**FlagLens Error:** \`${match.flagName}\` was not found in Flagsmith project \`${snapshot.projectId}\`.`
        )
      );
    }

    const md = new vscode.MarkdownString();
    md.isTrusted = true;

    md.appendMarkdown(`### $(flag) ${feature.name}\n`);
    md.appendMarkdown(
      `Type: \`${feature.type}\` • ID: \`${feature.id}\` • Updated ${daysSince(feature.lastModified)}d ago\n\n`
    );

    md.appendMarkdown(`| Environment | State | Value |\n| :--- | :--- | :--- |\n`);
    for (const env of Object.values(feature.environments)) {
      const stateLabel = env.enabled ? 'ON' : 'OFF';
      const valPreview = env.variations.length
        ? env.variations.map((v) => `${String(v.value)} (${v.percentage}%)`).join(', ')
        : env.rawValue !== null && env.rawValue !== ''
          ? `\`${String(env.rawValue).slice(0, 60)}\``
          : '—';
      md.appendMarkdown(`| ${env.envName} | **${stateLabel}** | ${valPreview} |\n`);
    }

    const defaultEnv = this.state.getDefaultEnvironment();
    const togglePayload = encodeURIComponent(
      JSON.stringify({ flagName: feature.name, envName: defaultEnv })
    );
    md.appendMarkdown(
      `\n[$(sync) Toggle in ${defaultEnv}](command:flaglens.toggleFlag?${togglePayload})`
    );

    return new vscode.Hover(md);
  }
}

class FlagLensCodeActionProvider implements vscode.CodeActionProvider {
  public provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diag of context.diagnostics) {
      if (diag.source !== 'FlagLens' || typeof diag.code !== 'string') continue;
      if (!diag.code.startsWith('suggest:')) continue;

      const suggestion = diag.code.slice('suggest:'.length);
      const fix = new vscode.CodeAction(
        `Replace with "${suggestion}"`,
        vscode.CodeActionKind.QuickFix
      );
      fix.edit = new vscode.WorkspaceEdit();
      fix.edit.replace(document.uri, diag.range, suggestion);
      fix.diagnostics = [diag];
      fix.isPreferred = true;
      actions.push(fix);
    }

    return actions;
  }
}

async function refreshDiagnosticsForDocument(
  document: vscode.TextDocument,
  state: FlagLensStateManager,
  collection: vscode.DiagnosticCollection
): Promise<void> {
  if (!['typescript', 'typescriptreact', 'javascript', 'javascriptreact'].includes(document.languageId)) {
    return;
  }
  const snapshot = await state.ensureSnapshot(false);
  if (!snapshot) return;

  const refs = scanSourceForFlags(document.getText(), document.uri.fsPath);
  const items = buildDiagnostics(snapshot, refs, state.getStaleAfterDays());

  const vsDiags: vscode.Diagnostic[] = items.map((item) => {
    const start = document.positionAt(item.reference.argStartOffset);
    const end = document.positionAt(item.reference.argEndOffset);
    const severity =
      item.type === 'unknown_flag'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;
    const diag = new vscode.Diagnostic(new vscode.Range(start, end), item.message, severity);
    diag.source = 'FlagLens';
    if (item.suggestion) {
      diag.code = `suggest:${item.suggestion}`;
    }
    return diag;
  });

  collection.set(document.uri, vsDiags);
}

export function activate(context: vscode.ExtensionContext): void {
  const state = new FlagLensStateManager();
  const diagnostics = vscode.languages.createDiagnosticCollection('flaglens');
  const treeProvider = new FlagLensTreeProvider(state);

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'flaglens.refresh';
  statusBar.text = '$(flag) FlagLens: Syncing...';
  statusBar.show();

  const updateStatusBar = () => {
    const snap = state.getSnapshot();
    statusBar.text = snap
      ? `$(flag) FlagLens: ${snap.features.length} flags`
      : '$(flag) FlagLens: Not configured';
  };
  state.onDidUpdate(updateStatusBar);

  context.subscriptions.push(
    diagnostics,
    statusBar,
    vscode.window.registerTreeDataProvider('flaglensExplorer', treeProvider),
    vscode.languages.registerCodeLensProvider(SUPPORTED_LANGUAGES, new FlagLensCodeLensProvider(state)),
    vscode.languages.registerHoverProvider(SUPPORTED_LANGUAGES, new FlagLensHoverProvider(state)),
    vscode.languages.registerCodeActionsProvider(SUPPORTED_LANGUAGES, new FlagLensCodeActionProvider()),

    vscode.commands.registerCommand('flaglens.refresh', async () => {
      try {
        await state.ensureSnapshot(true);
        if (vscode.window.activeTextEditor) {
          await refreshDiagnosticsForDocument(vscode.window.activeTextEditor.document, state, diagnostics);
        }
        vscode.window.showInformationMessage('FlagLens: Synced flags from Flagsmith.');
      } catch (err) {
        vscode.window.showErrorMessage(
          `FlagLens sync failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }),

    vscode.commands.registerCommand('flaglens.toggleFlag', async (rawArg?: ToggleArgs | FlagTreeItem) => {
      try {
        let flagName: string | undefined;
        let envName: string | undefined;

        if (rawArg instanceof FlagTreeItem) {
          flagName = rawArg.feature?.name;
          envName = rawArg.envName;
        } else if (rawArg && typeof rawArg === 'object') {
          flagName = rawArg.flagName;
          envName = rawArg.envName;
        }

        if (!flagName) {
          const snap = await state.ensureSnapshot(false);
          if (!snap) return;
          flagName = await vscode.window.showQuickPick(
            snap.features.map((f) => f.name),
            { placeHolder: 'Select Flagsmith flag to toggle' }
          );
        }
        if (!flagName) return;

        const res = await state.toggleFlag(flagName, envName);
        if (res) {
          vscode.window.showInformationMessage(
            `FlagLens: "${flagName}" in ${res.envName} is now ${res.enabled ? 'ON' : 'OFF'}`
          );
        }
      } catch (err) {
        vscode.window.showErrorMessage(
          `FlagLens toggle failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }),

    vscode.commands.registerCommand('flaglens.reapFlag', async (arg?: { flagName?: string }) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !arg?.flagName) return;

      const snap = await state.ensureSnapshot(false);
      const feature = snap?.features.find((f) => f.name === arg.flagName);
      const keepEnabled = feature ? !isUniformlyDisabled(feature) : true;
      const result = reapFlagInSource(editor.document.getText(), arg.flagName, keepEnabled);
      if (!result.changed) {
        vscode.window.showInformationMessage(`No prunable branches found for "${arg.flagName}" in active file.`);
        return;
      }

      const fullRange = new vscode.Range(
        editor.document.positionAt(0),
        editor.document.positionAt(editor.document.getText().length)
      );
      const edit = new vscode.WorkspaceEdit();
      edit.replace(editor.document.uri, fullRange, result.code);
      await vscode.workspace.applyEdit(edit);
      vscode.window.showInformationMessage(
        `FlagLens Reaped ${result.removals} dead branch(es) for "${arg.flagName}"!`
      );
    }),

    vscode.commands.registerCommand('flaglens.generateTypes', async () => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return;
      const terminal = vscode.window.createTerminal('FlagLens');
      terminal.show();
      const targetOut = fs.existsSync(path.join(root, 'examples/demo-app/src'))
        ? 'examples/demo-app/src/flaglens.generated.ts'
        : 'src/flaglens.generated.ts';
      terminal.sendText(`node packages/cli/dist/index.js generate --out ${targetOut}`);
    }),

    vscode.workspace.onDidOpenTextDocument((doc) => {
      void refreshDiagnosticsForDocument(doc, state, diagnostics);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      void refreshDiagnosticsForDocument(event.document, state, diagnostics);
    })
  );

  void state
    .ensureSnapshot(false)
    .then(() => {
      updateStatusBar();
      if (vscode.window.activeTextEditor) {
        void refreshDiagnosticsForDocument(vscode.window.activeTextEditor.document, state, diagnostics);
      }
    })
    .catch((err) => {
      statusBar.text = '$(warning) FlagLens: Error';
      statusBar.tooltip = err instanceof Error ? err.message : String(err);
    });
}

export function deactivate(): void {}

