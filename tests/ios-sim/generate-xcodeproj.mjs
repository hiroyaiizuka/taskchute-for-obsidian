import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projDir = path.join(__dirname, "TaskChuteSimHost.xcodeproj");
const schemesDir = path.join(projDir, "xcshareddata", "xcschemes");

fs.mkdirSync(schemesDir, { recursive: true });

// Deterministic 24-hex-char Xcode object IDs
const ID = {
  project: "AA0000000000000000000001",
  mainGroup: "AA0000000000000000000002",
  appGroup: "AA0000000000000000000003",
  uiTestsGroup: "AA0000000000000000000004",
  productsGroup: "AA0000000000000000000005",

  appProduct: "AA0000000000000000000010",
  uiTestsProduct: "AA0000000000000000000011",

  appDelegateFile: "AA0000000000000000000020",
  viewControllerFile: "AA0000000000000000000021",
  webAssetsFile: "AA0000000000000000000022",
  uiTestsFile: "AA0000000000000000000023",
  pageLogFile: "AA0000000000000000000024",

  appDelegateBuild: "AA0000000000000000000030",
  viewControllerBuild: "AA0000000000000000000031",
  webAssetsBuild: "AA0000000000000000000032",
  uiTestsBuild: "AA0000000000000000000033",
  pageLogBuild: "AA0000000000000000000034",

  appSourcesPhase: "AA0000000000000000000040",
  appFrameworksPhase: "AA0000000000000000000041",
  appResourcesPhase: "AA0000000000000000000042",
  uiTestsSourcesPhase: "AA0000000000000000000043",
  uiTestsFrameworksPhase: "AA0000000000000000000044",
  uiTestsResourcesPhase: "AA0000000000000000000045",

  appTarget: "AA0000000000000000000050",
  uiTestsTarget: "AA0000000000000000000051",
  targetProxy: "AA0000000000000000000052",
  targetDep: "AA0000000000000000000053",

  projConfigList: "AA0000000000000000000060",
  projDebugConfig: "AA0000000000000000000061",
  projReleaseConfig: "AA0000000000000000000062",

  appConfigList: "AA0000000000000000000063",
  appDebugConfig: "AA0000000000000000000064",
  appReleaseConfig: "AA0000000000000000000065",

  uiTestsConfigList: "AA0000000000000000000066",
  uiTestsDebugConfig: "AA0000000000000000000067",
  uiTestsReleaseConfig: "AA0000000000000000000068",
};

const pbxproj = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 56;
	objects = {

/* Begin PBXBuildFile section */
		${ID.appDelegateBuild} /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ID.appDelegateFile} /* AppDelegate.swift */; };
		${ID.viewControllerBuild} /* ViewController.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ID.viewControllerFile} /* ViewController.swift */; };
		${ID.pageLogBuild} /* PageLog.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ID.pageLogFile} /* PageLog.swift */; };
		${ID.webAssetsBuild} /* WebAssets in Resources */ = {isa = PBXBuildFile; fileRef = ${ID.webAssetsFile} /* WebAssets */; };
		${ID.uiTestsBuild} /* AutocompleteKeyboardUITests.swift in Sources */ = {isa = PBXBuildFile; fileRef = ${ID.uiTestsFile} /* AutocompleteKeyboardUITests.swift */; };
/* End PBXBuildFile section */

/* Begin PBXContainerItemProxy section */
		${ID.targetProxy} /* PBXContainerItemProxy */ = {
			isa = PBXContainerItemProxy;
			containerPortal = ${ID.project} /* Project object */;
			proxyType = 1;
			remoteGlobalIDString = ${ID.appTarget};
			remoteInfo = TaskChuteSimHost;
		};
/* End PBXContainerItemProxy section */

/* Begin PBXFileReference section */
		${ID.appProduct} /* TaskChuteSimHost.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = TaskChuteSimHost.app; sourceTree = BUILT_PRODUCTS_DIR; };
		${ID.uiTestsProduct} /* TaskChuteSimHostUITests.xctest */ = {isa = PBXFileReference; explicitFileType = wrapper.cfbundle; includeInIndex = 0; path = TaskChuteSimHostUITests.xctest; sourceTree = BUILT_PRODUCTS_DIR; };
		${ID.appDelegateFile} /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
		${ID.viewControllerFile} /* ViewController.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ViewController.swift; sourceTree = "<group>"; };
		${ID.pageLogFile} /* PageLog.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = PageLog.swift; sourceTree = "<group>"; };
		${ID.webAssetsFile} /* WebAssets */ = {isa = PBXFileReference; lastKnownFileType = folder; path = WebAssets; sourceTree = "<group>"; };
		${ID.uiTestsFile} /* AutocompleteKeyboardUITests.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AutocompleteKeyboardUITests.swift; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		${ID.appFrameworksPhase} /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
		${ID.uiTestsFrameworksPhase} /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		${ID.mainGroup} = {
			isa = PBXGroup;
			children = (
				${ID.appGroup} /* TaskChuteSimHost */,
				${ID.uiTestsGroup} /* TaskChuteSimHostUITests */,
				${ID.productsGroup} /* Products */,
			);
			sourceTree = "<group>";
		};
		${ID.appGroup} /* TaskChuteSimHost */ = {
			isa = PBXGroup;
			children = (
				${ID.appDelegateFile} /* AppDelegate.swift */,
				${ID.viewControllerFile} /* ViewController.swift */,
				${ID.pageLogFile} /* PageLog.swift */,
				${ID.webAssetsFile} /* WebAssets */,
			);
			path = TaskChuteSimHost;
			sourceTree = "<group>";
		};
		${ID.uiTestsGroup} /* TaskChuteSimHostUITests */ = {
			isa = PBXGroup;
			children = (
				${ID.uiTestsFile} /* AutocompleteKeyboardUITests.swift */,
			);
			path = TaskChuteSimHostUITests;
			sourceTree = "<group>";
		};
		${ID.productsGroup} /* Products */ = {
			isa = PBXGroup;
			children = (
				${ID.appProduct} /* TaskChuteSimHost.app */,
				${ID.uiTestsProduct} /* TaskChuteSimHostUITests.xctest */,
			);
			name = Products;
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		${ID.appTarget} /* TaskChuteSimHost */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ID.appConfigList} /* Build configuration list for PBXNativeTarget "TaskChuteSimHost" */;
			buildPhases = (
				${ID.appSourcesPhase} /* Sources */,
				${ID.appFrameworksPhase} /* Frameworks */,
				${ID.appResourcesPhase} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = TaskChuteSimHost;
			productName = TaskChuteSimHost;
			productReference = ${ID.appProduct} /* TaskChuteSimHost.app */;
			productType = "com.apple.product-type.application";
		};
		${ID.uiTestsTarget} /* TaskChuteSimHostUITests */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ID.uiTestsConfigList} /* Build configuration list for PBXNativeTarget "TaskChuteSimHostUITests" */;
			buildPhases = (
				${ID.uiTestsSourcesPhase} /* Sources */,
				${ID.uiTestsFrameworksPhase} /* Frameworks */,
				${ID.uiTestsResourcesPhase} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
				${ID.targetDep} /* PBXTargetDependency */,
			);
			name = TaskChuteSimHostUITests;
			productName = TaskChuteSimHostUITests;
			productReference = ${ID.uiTestsProduct} /* TaskChuteSimHostUITests.xctest */;
			productType = "com.apple.product-type.bundle.ui-testing";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		${ID.project} /* Project object */ = {
			isa = PBXProject;
			attributes = {
				BuildIndependentTargetsInParallel = 1;
				LastSwiftUpdateCheck = 1600;
				LastUpgradeCheck = 1600;
				TargetAttributes = {
					${ID.appTarget} = {
						CreatedOnToolsVersion = 16.0;
					};
					${ID.uiTestsTarget} = {
						CreatedOnToolsVersion = 16.0;
						TestTargetID = ${ID.appTarget};
					};
				};
			};
			buildConfigurationList = ${ID.projConfigList} /* Build configuration list for PBXProject "TaskChuteSimHost" */;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
				Base,
			);
			mainGroup = ${ID.mainGroup};
			productRefGroup = ${ID.productsGroup} /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				${ID.appTarget} /* TaskChuteSimHost */,
				${ID.uiTestsTarget} /* TaskChuteSimHostUITests */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		${ID.appResourcesPhase} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				${ID.webAssetsBuild} /* WebAssets in Resources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
		${ID.uiTestsResourcesPhase} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		${ID.appSourcesPhase} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				${ID.appDelegateBuild} /* AppDelegate.swift in Sources */,
				${ID.viewControllerBuild} /* ViewController.swift in Sources */,
				${ID.pageLogBuild} /* PageLog.swift in Sources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
		${ID.uiTestsSourcesPhase} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				${ID.uiTestsBuild} /* AutocompleteKeyboardUITests.swift in Sources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin PBXTargetDependency section */
		${ID.targetDep} /* PBXTargetDependency */ = {
			isa = PBXTargetDependency;
			target = ${ID.appTarget} /* TaskChuteSimHost */;
			targetProxy = ${ID.targetProxy} /* PBXContainerItemProxy */;
		};
/* End PBXTargetDependency section */

/* Begin XCBuildConfiguration section */
		${ID.projDebugConfig} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				CODE_SIGN_IDENTITY = "-";
				CODE_SIGN_STYLE = Automatic;
				IPHONEOS_DEPLOYMENT_TARGET = 16.0;
				SDKROOT = iphoneos;
				SWIFT_OPTIMIZATION_LEVEL = "-Onone";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			};
			name = Debug;
		};
		${ID.projReleaseConfig} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				CODE_SIGN_IDENTITY = "-";
				CODE_SIGN_STYLE = Automatic;
				IPHONEOS_DEPLOYMENT_TARGET = 16.0;
				SDKROOT = iphoneos;
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			};
			name = Release;
		};
		${ID.appDebugConfig} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				GENERATE_INFOPLIST_FILE = YES;
				INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents = YES;
				INFOPLIST_KEY_UILaunchScreen_Generation = YES;
				INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad = "UIInterfaceOrientationPortrait UIInterfaceOrientationPortraitUpsideDown UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight";
				INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone = "UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight";
				PRODUCT_BUNDLE_IDENTIFIER = "com.taskchute.simhost";
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			};
			name = Debug;
		};
		${ID.appReleaseConfig} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				GENERATE_INFOPLIST_FILE = YES;
				INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents = YES;
				INFOPLIST_KEY_UILaunchScreen_Generation = YES;
				INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad = "UIInterfaceOrientationPortrait UIInterfaceOrientationPortraitUpsideDown UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight";
				INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone = "UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight";
				PRODUCT_BUNDLE_IDENTIFIER = "com.taskchute.simhost";
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
			};
			name = Release;
		};
		${ID.uiTestsDebugConfig} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				GENERATE_INFOPLIST_FILE = YES;
				PRODUCT_BUNDLE_IDENTIFIER = "com.taskchute.simhost.uitests";
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				TEST_TARGET_NAME = TaskChuteSimHost;
			};
			name = Debug;
		};
		${ID.uiTestsReleaseConfig} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				GENERATE_INFOPLIST_FILE = YES;
				PRODUCT_BUNDLE_IDENTIFIER = "com.taskchute.simhost.uitests";
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				TEST_TARGET_NAME = TaskChuteSimHost;
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		${ID.projConfigList} /* Build configuration list for PBXProject "TaskChuteSimHost" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.projDebugConfig} /* Debug */,
				${ID.projReleaseConfig} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		};
		${ID.appConfigList} /* Build configuration list for PBXNativeTarget "TaskChuteSimHost" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.appDebugConfig} /* Debug */,
				${ID.appReleaseConfig} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		};
		${ID.uiTestsConfigList} /* Build configuration list for PBXNativeTarget "TaskChuteSimHostUITests" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.uiTestsDebugConfig} /* Debug */,
				${ID.uiTestsReleaseConfig} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Debug;
		};
/* End XCConfigurationList section */
	};
	rootObject = ${ID.project} /* Project object */;
}
`;

const schemeXml = `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1600"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ID.appTarget}"
               BuildableName = "TaskChuteSimHost.app"
               BlueprintName = "TaskChuteSimHost"
               ReferencedContainer = "container:TaskChuteSimHost.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "NO"
            buildForArchiving = "NO"
            buildForAnalyzing = "NO">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ID.uiTestsTarget}"
               BuildableName = "TaskChuteSimHostUITests.xctest"
               BlueprintName = "TaskChuteSimHostUITests"
               ReferencedContainer = "container:TaskChuteSimHost.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference
            skipped = "NO">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ID.uiTestsTarget}"
               BuildableName = "TaskChuteSimHostUITests.xctest"
               BlueprintName = "TaskChuteSimHostUITests"
               ReferencedContainer = "container:TaskChuteSimHost.xcodeproj">
            </BuildableReference>
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ID.appTarget}"
            BuildableName = "TaskChuteSimHost.app"
            BlueprintName = "TaskChuteSimHost"
            ReferencedContainer = "container:TaskChuteSimHost.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
</Scheme>
`;

fs.writeFileSync(path.join(projDir, "project.pbxproj"), pbxproj, "utf8");
fs.writeFileSync(path.join(schemesDir, "TaskChuteSimHost.xcscheme"), schemeXml, "utf8");
console.log("Generated Xcode project at", projDir);
