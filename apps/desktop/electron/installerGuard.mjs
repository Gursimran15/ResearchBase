// Tries the rules of installer.nsh (reviews M46-B03, M46-B06) without installing anything: the same file is built into a
// small program that asks them as electron-builder's installer and uninstaller do, and ends. It writes nothing but the
// folder it is given, which the installer too makes before it asks. That the real installer asks them is electron-builder's
// part (`customInit`, `customUnInit`), and is seen when somebody installs.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const program = (include, out, when) => `Unicode true
!include LogicLib.nsh
!include FileFunc.nsh
!include "${include}"
!define APP_FILENAME "ResearchBase"
!define APP_EXECUTABLE_FILENAME "ResearchBase.exe"
!define isForAllUsers '"$R7" == "1"'
Name "guard"
OutFile "${out}"
RequestExecutionLevel user
SilentInstall silent
Var isForceCurrentInstall
Function .onInit
  \${GetParameters} $R0
  ClearErrors
  \${GetOptions} $R0 "/allusers" $R1
  \${IfNot} \${Errors}
    StrCpy $R7 "1"
  \${EndIf}
  ; Not for the folder of this computer's own library, which is only compared by its name here.
  \${If} $INSTDIR != "$LOCALAPPDATA\\ResearchBase"
    ${when === 'customInit' ? 'SetOutPath $INSTDIR' : ''}
  \${EndIf}
  !insertmacro ${when}
  !insertmacro customInstallMode
  \${If} $isForceCurrentInstall != "1"
    SetErrorLevel 3
    Quit
  \${EndIf}
  SetErrorLevel 0
  Quit
FunctionEnd
Section
SectionEnd
`;

/** Throws when a rule does not hold. `work` is a folder of its own. */
export function checkGuard(makensis, include, work) {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const build = (when) => {
    const script = path.join(work, `${when}.nsi`), out = path.join(work, `${when}.exe`);
    fs.writeFileSync(script, `\uFEFF${program(include, out, when)}`);
    execFileSync(makensis, ['-V2', '-WX', script], { stdio: 'pipe' });
    return (folder, ...more) => spawnSync(out, ['/S', ...more, `/D=${folder}`], { windowsVerbatimArguments: true, timeout: 30_000 }).status;
  };
  const folder = (name, ...files) => {
    const dir = path.join(work, name);
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), ''); }
    return dir;
  };
  const library = path.join(process.env.LOCALAPPDATA, 'ResearchBase');
  const install = build('customInit'), remove = build('customUnInit');
  fs.mkdirSync(path.join(work, 'empty'));
  const cases = [
    ['installs into a new folder', install(path.join(work, 'new')), 0],
    ['installs into an empty folder', install(path.join(work, 'empty')), 0],
    ['installs over ResearchBase', install(folder('same', 'ResearchBase.exe', 'resources/app.asar')), 0],
    ['refuses a folder with anything else', install(folder('other', 'thesis.docx')), 2],
    ['refuses a folder with a hidden name', install(folder('dots', '.git/config')), 2],
    ['refuses the folder of the library', install(library), 2],
    ['refuses it with a stroke at its end', install(`${library}\\`), 2],
    ['refuses a library elsewhere, also with ResearchBase in it', install(folder('library', 'data/x.sqlite', 'ResearchBase.exe')), 2],
    ['refuses to install for everyone', install(path.join(work, 'all'), '/allusers'), 2],
    ['removes ResearchBase', remove(folder('mine', 'ResearchBase.exe')), 0],
    ['refuses to remove the folder of the library', remove(library), 2],
    ['refuses to remove a library elsewhere', remove(folder('library2', 'data/x.sqlite', 'ResearchBase.exe')), 2],
    ['refuses to remove a folder without ResearchBase', remove(folder('other2', 'thesis.docx')), 2],
  ];
  const wrong = cases.filter(([, got, want]) => got !== want).map(([what, got]) => `${what}: ended with ${got}`);
  if (wrong.length) throw new Error(`The installer's rules do not hold. ${wrong.join('; ')}`);
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  return cases.length;
}
