//! `.memoryignore`: `.gitignore`-style rules honored by MCP writes, ingestion and the live
//! file watcher. Sources, in increasing precedence:
//! 1. built-in defaults (VCS folders, build outputs and caches, lockfiles, keys, env files,
//!    databases, binaries);
//! 2. the global `~/.cobalt/.memoryignore`;
//! 3. the project's git ignores: `<root>/.gitignore` and `<root>/.git/info/exclude` (what git
//!    ignores is generated or private, never useful as memory; nested `.gitignore` files are not
//!    read);
//! 4. `<root>/.memoryignore` of the project.
//!
//! Later rules override earlier ones, so a project can re-include a default with `!pattern`.

use std::path::{Path, PathBuf};

use ignore::gitignore::{Gitignore, GitignoreBuilder};

use crate::error::{CobaltError, Result};
use crate::paths::MEMORY_IGNORE_FILE;

/// Built-in rules applied to every root.
pub const DEFAULT_IGNORES: &[&str] = &[
    ".git/",
    ".hg/",
    ".svn/",
    "node_modules/",
    "target/",
    "dist/",
    "build/",
    ".next/",
    ".venv/",
    "venv/",
    "__pycache__/",
    ".cobalt/",
    ".agent-logs/",
    ".idea/",
    ".DS_Store",
    "*.db",
    "*.db-*",
    "*.sqlite",
    "*.sqlite-*",
    ".env",
    ".env.*",
    "!.env.example",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.keystore",
    "id_rsa*",
    "id_ed25519*",
    "id_ecdsa*",
    ".npmrc",
    ".pypirc",
    // Terraform state stores every managed secret in plain text.
    "*.tfstate",
    "*.tfstate.*",
    "*.lock",
    "pnpm-lock.yaml",
    "package-lock.json",
    "*.min.js",
    "*.map",
    // Caches, build outputs and dependency trees of common ecosystems.
    "site-packages/",
    ".cache/",
    "coverage/",
    ".turbo/",
    ".parcel-cache/",
    ".svelte-kit/",
    ".nuxt/",
    ".gradle/",
    ".pytest_cache/",
    ".mypy_cache/",
    ".tox/",
    "*.pyc",
    // Native builds: CMake, Android NDK, Ninja and C/C++ language servers.
    ".cxx/",
    ".externalNativeBuild/",
    "CMakeFiles/",
    "cmake-build-*/",
    "CMakeCache.txt",
    ".ninja_log",
    ".ninja_deps",
    ".ccls-cache/",
    // Kotlin, Apple platforms, Dart/Flutter and Visual Studio.
    ".kotlin/",
    ".build/",
    "DerivedData/",
    "xcuserdata/",
    "Pods/",
    "**/Carthage/Build/",
    ".dart_tool/",
    ".vs/",
    // JavaScript frameworks, package managers and deploy tools.
    ".expo/",
    ".angular/",
    ".astro/",
    ".docusaurus/",
    ".output/",
    ".vercel/",
    ".netlify/",
    ".wrangler/",
    ".serverless/",
    "storybook-static/",
    "**/.nx/cache/",
    "**/.nx/workspace-data/",
    ".pnpm-store/",
    "**/.yarn/cache/",
    "**/.yarn/unplugged/",
    ".pnp.cjs",
    ".pnp.loader.mjs",
    "bower_components/",
    ".eslintcache",
    ".stylelintcache",
    "*.tsbuildinfo",
    ".sass-cache/",
    // Python.
    ".ruff_cache/",
    ".hypothesis/",
    ".nox/",
    ".pixi/",
    ".eggs/",
    "*.egg-info/",
    "htmlcov/",
    ".ipynb_checkpoints/",
    // Elixir, Erlang and OCaml (`_build/`), Haskell, Elm, Zig, Scala, Clojure, R and Godot.
    "_build/",
    ".elixir_ls/",
    "_opam/",
    ".stack-work/",
    "dist-newstyle/",
    "elm-stuff/",
    "zig-cache/",
    ".zig-cache/",
    "zig-out/",
    ".metals/",
    ".bloop/",
    ".cpcache/",
    ".shadow-cljs/",
    ".Rproj.user/",
    "**/renv/library/",
    ".godot/",
    ".import/",
    // Static site output, infrastructure tools and local environments.
    "_site/",
    ".jekyll-cache/",
    ".terraform/",
    ".terragrunt-cache/",
    ".aws-sam/",
    "cdk.out/",
    ".vagrant/",
    ".direnv/",
    // Compiled objects and packaged apps.
    "*.o",
    "*.obj",
    "*.a",
    "*.lib",
    "*.class",
    "*.jar",
    "*.war",
    "*.aar",
    "*.apk",
    "*.aab",
    "*.dex",
    "*.ipa",
    // Databases, binaries, model weights, archives and media (never useful as memories).
    "*.sqlite3",
    "*.so",
    "*.dll",
    "*.dylib",
    "*.exe",
    "*.bin",
    "*.pack",
    "*.onnx",
    "*.pt",
    "*.pth",
    "*.safetensors",
    "*.parquet",
    "*.zip",
    "*.tar",
    "*.gz",
    "*.7z",
    "*.rar",
    "*.iso",
    "*.mp4",
    "*.mov",
    "*.mkv",
    "*.mp3",
    "*.wav",
];

/// Compiled matcher for one root directory.
#[derive(Debug, Clone)]
pub struct MemoryIgnore {
    root: PathBuf,
    matcher: Gitignore,
}

impl MemoryIgnore {
    /// Builds the matcher for `root`, loading the global file from `global_dir` (usually the
    /// Cobalt home) when given.
    pub fn for_root(root: &Path, global_dir: Option<&Path>) -> Result<Self> {
        let mut builder = GitignoreBuilder::new(root);
        for line in DEFAULT_IGNORES {
            builder
                .add_line(None, line)
                .map_err(|e| CobaltError::Internal(format!("default ignore rule '{line}': {e}")))?;
        }
        let mut files = Vec::new();
        if let Some(dir) = global_dir {
            files.push(dir.join(MEMORY_IGNORE_FILE));
        }
        files.push(root.join(".gitignore"));
        files.push(root.join(".git").join("info").join("exclude"));
        files.push(root.join(MEMORY_IGNORE_FILE));
        for file in files.into_iter().filter(|f| f.is_file()) {
            if let Some(err) = builder.add(&file) {
                if file.file_name().is_some_and(|n| n != MEMORY_IGNORE_FILE) {
                    // A git ignore file Cobalt does not own: keep its valid lines, never fail.
                    continue;
                }
                return Err(CobaltError::InvalidInput(format!(
                    "invalid {}: {err}",
                    file.display()
                )));
            }
        }
        let matcher = builder
            .build()
            .map_err(|e| CobaltError::InvalidInput(format!("memoryignore: {e}")))?;
        Ok(Self {
            root: root.to_path_buf(),
            matcher,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `true` if `path` (absolute, or relative to the root) or any of its parents is ignored.
    /// Paths outside the root are never ignored by this matcher.
    pub fn is_ignored(&self, path: &Path, is_dir: bool) -> bool {
        let full = if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.root.join(path)
        };
        if !full.starts_with(&self.root) {
            return false;
        }
        self.matcher
            .matched_path_or_any_parents(&full, is_dir)
            .is_ignore()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_ignores_apply_and_memoryignore_can_reinclude() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join(".gitignore"),
            "gen/schemas/\n/private/\nnotes.md\n",
        )
        .unwrap();
        std::fs::create_dir_all(root.join(".git/info")).unwrap();
        std::fs::write(root.join(".git/info/exclude"), "scratch.txt\n").unwrap();
        std::fs::write(root.join(MEMORY_IGNORE_FILE), "!notes.md\n").unwrap();
        let mi = MemoryIgnore::for_root(root, None).unwrap();

        assert!(mi.is_ignored(&root.join("gen/schemas/acl.json"), false));
        assert!(mi.is_ignored(&root.join("private"), true));
        assert!(mi.is_ignored(&root.join("scratch.txt"), false));
        assert!(
            !mi.is_ignored(&root.join("notes.md"), false),
            "re-included by .memoryignore"
        );
        assert!(!mi.is_ignored(&root.join("src/main.rs"), false));
    }

    #[test]
    fn defaults_and_project_rules() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join(MEMORY_IGNORE_FILE),
            "secrets/\n*.log\n!keep.log\n!Cargo.lock\n",
        )
        .unwrap();
        let mi = MemoryIgnore::for_root(root, None).unwrap();

        assert!(mi.is_ignored(&root.join("node_modules/react/index.js"), false));
        assert!(mi.is_ignored(&root.join("target"), true));
        assert!(mi.is_ignored(&root.join(".env"), false));
        assert!(mi.is_ignored(&root.join("config/.env.production"), false));
        assert!(!mi.is_ignored(&root.join(".env.example"), false));
        assert!(mi.is_ignored(&root.join("certs/server.pem"), false));
        assert!(mi.is_ignored(Path::new("secrets/token.txt"), false));
        assert!(mi.is_ignored(Path::new("logs/app.log"), false));
        assert!(!mi.is_ignored(Path::new("logs/keep.log"), false));
        assert!(!mi.is_ignored(Path::new("Cargo.lock"), false));
        assert!(mi.is_ignored(Path::new("yarn.lock"), false));
        assert!(!mi.is_ignored(&root.join("src/main.rs"), false));
        assert!(mi.is_ignored(&root.join(".rag/db/chroma.sqlite3"), false));
        assert!(mi.is_ignored(&root.join("venv/lib/python3/site-packages/x.py"), false));
        assert!(mi.is_ignored(&root.join("lib/libtorch.so"), false));
        assert!(!mi.is_ignored(&root.join("docs/manual.pdf"), false));
        assert!(!mi.is_ignored(&root.join("shots/board.png"), false));
        assert!(!mi.is_ignored(Path::new("/elsewhere/.env"), false));
    }

    #[test]
    fn build_outputs_and_caches_of_common_ecosystems_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let mi = MemoryIgnore::for_root(dir.path(), None).unwrap();
        for ignored in [
            ".cxx/a.json",
            "app/.cxx/Debug/4x1q/arm64-v8a/compile_commands.json",
            "app/.cxx/Debug/4x1q/arm64-v8a/CMakeFiles/native.dir/native.cpp.o",
            "app/.externalNativeBuild/cmake/debug/build.ninja",
            "native/CMakeFiles/3.22.1/CMakeCCompiler.cmake",
            "cmake-build-debug/compile_commands.json",
            "native/CMakeCache.txt",
            "out/.ninja_log",
            ".ninja_deps",
            ".kotlin/sessions/x.salive",
            "ios/Pods/Alamofire/Source/Session.swift",
            "ios/Carthage/Build/iOS/Kit.framework/Info.plist",
            "DerivedData/App/info.plist",
            "App.xcodeproj/xcuserdata/me.xcuserdatad/breakpoints.xcbkptlist",
            ".build/debug.yaml",
            ".dart_tool/package_config.json",
            ".vs/App/v17/.suo",
            ".expo/settings.json",
            ".angular/cache/state.json",
            ".output/server/index.mjs",
            ".vercel/project.json",
            "web/.nx/cache/run.json",
            ".pnpm-store/v3/index.json",
            ".yarn/cache/react.zip",
            "front/.yarn/unplugged/esbuild/package.json",
            ".pnp.cjs",
            "bower_components/jquery/jquery.js",
            ".eslintcache",
            "tsconfig.tsbuildinfo",
            ".ruff_cache/0.4/cache",
            "src/app.egg-info/PKG-INFO",
            "notebooks/.ipynb_checkpoints/eda-checkpoint.ipynb",
            "_build/dev/lib/app/ebin/app.app",
            "docs/_build/html/index.html",
            ".stack-work/dist/x/setup-config",
            "dist-newstyle/cache/plan.json",
            "elm-stuff/0.19.1/d.dat",
            "zig-cache/h/x.txt",
            ".zig-cache/h/x.txt",
            "zig-out/bin/app",
            "renv/library/R-4.3/x86_64/cli/DESCRIPTION",
            ".godot/imported/icon.png-x.md5",
            "_site/index.html",
            "infra/.terraform/modules/modules.json",
            "infra/terraform.tfstate",
            "infra/terraform.tfstate.backup",
            "native/obj/util.o",
            "libs/libcore.a",
            "x64/Release/core.lib",
            "gradle/wrapper/gradle-wrapper.jar",
            "classes/com/app/Main.class",
            "app/release/app-release.apk",
            "app/release/app-release.aab",
            "app/classes.dex",
            "export/App.ipa",
        ] {
            assert!(mi.is_ignored(Path::new(ignored), false), "{ignored}");
        }
        for kept in [
            "src/main.rs",
            "src/bin/main.rs",
            "build.gradle",
            "app/build.gradle.kts",
            "BUILD.bazel",
            "CMakeLists.txt",
            "cmake/toolchain.cmake",
            "app/src/main/cpp/native-lib.cpp",
            "lib/main.dart",
            "bin/setup.sh",
            "out/notes.md",
            "obj/README.md",
            "deps/README.md",
            "vendor/github.com/x/y.go",
            "packages/core/index.ts",
            ".yarn/releases/yarn-4.1.0.cjs",
            ".yarnrc.yml",
            "src/build_info.rs",
            "App/Prefix.pch",
            "docs/_static/style.css",
            "infra/main.tf",
        ] {
            assert!(!mi.is_ignored(Path::new(kept), false), "{kept}");
        }
        // Folder rules only match folders, never a file with the same name.
        assert!(!mi.is_ignored(Path::new("Pods"), false));
        assert!(mi.is_ignored(Path::new("Pods"), true));
    }

    #[test]
    fn a_project_can_reinclude_new_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(
            root.join(MEMORY_IGNORE_FILE),
            "!Pods/\n!_build/\n!*.jar\n!.cxx/notes.md\n",
        )
        .unwrap();
        let mi = MemoryIgnore::for_root(root, None).unwrap();
        assert!(!mi.is_ignored(Path::new("Pods/Kit/Kit.swift"), false));
        assert!(!mi.is_ignored(Path::new("docs/_build/index.html"), false));
        assert!(!mi.is_ignored(Path::new("libs/tool.jar"), false));
        assert!(!mi.is_ignored(Path::new(".cxx/notes.md"), false));
        assert!(mi.is_ignored(Path::new(".cxx/a.json"), false));
        assert!(mi.is_ignored(Path::new("libs/tool.apk"), false));
    }

    #[test]
    fn global_file_is_applied_and_project_overrides_it() {
        let home = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join(MEMORY_IGNORE_FILE), "*.csv\ndrafts/\n").unwrap();
        std::fs::write(project.path().join(MEMORY_IGNORE_FILE), "!data.csv\n").unwrap();
        let mi = MemoryIgnore::for_root(project.path(), Some(home.path())).unwrap();
        assert!(mi.is_ignored(Path::new("export.csv"), false));
        assert!(!mi.is_ignored(Path::new("data.csv"), false));
        assert!(mi.is_ignored(Path::new("drafts/idea.md"), false));
    }
}
