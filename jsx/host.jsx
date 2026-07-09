/** ... existing header comments ... */

#include "../lib/json2.js"

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
function readTextFile(path) {
  try {
    var f = new File(path);
    if (!f.exists) return null;
    f.open("r");
    var txt = f.read();
    f.close();
    return txt;
  } catch (e) {
    return null;
  }
}

function fileExists(path) {
  try {
    return new File(path).exists;
  } catch (e) {
    return false;
  }
}

/**
 * Convert frame number to Premiere ticks.
 * Premiere tick rate: 254016000000 ticks per second.
 */
function framesToTicks(frameNumber, frameRate) {
  var TICK_RATE = 254016000000;
  var ticksPerFrame = TICK_RATE / frameRate;
  return Math.round(frameNumber * ticksPerFrame);
}

/**
 * Set sequence in/out points by frame numbers.
 * Returns true on success, false if skipped or failed.
 */
function setInOutPoints(seq, inFrame, outFrame) {
  try{
    var intime = new Time();
    intime.ticks = String(Number(inFrame)*Number(seq.timebase));
    seq.setInPoint(intime);
    var endtime = new Time();
    endtime.ticks = String(Number(outFrame)*Number(seq.timebase));
    seq.setOutPoint(endtime);
  }catch(e){
    $.writeln(e);
  }
}



function getAppStatus() {
  var proj = null;
  try {
    if (app && app.project) {
      proj = {
        name: app.project.name || "",
        path: ((app.project.path || "") + "/" + (app.project.name || "")).replace(/\/+/, "/"),
        isDirty: app.project.isDirty || false,
        hasSequence: !!(app.project.sequence)
      };
    }
  } catch (e) {}

  return JSON.stringify({
    status: "ok",
    version: app.version || "unknown",
    project: proj,
    timestamp: new Date().toISOString()
  });
}

function ping() { return "pong"; }



function print(msg) {
    app.setSDKEventMessage(msg, "info");
}


// ---------------------------------------------------------------------------
// MOV Export — handles in/out point frames, returns encoding status
// ---------------------------------------------------------------------------

/**
 * MOV export with in/out frame range via Premiere encoder.
 * Returns { status:"encoding", jobId, outputPath } so the Node.js bridge
 * can track file progress asynchronously.
 */


function open_new_file(filpath) {
  var src = new File(filpath);
  var dstFolder = new Folder(
    "~/Documents/Adobe/Premiere Pro/server"
  );
  if (!dstFolder.exists) {
    dstFolder.create();
  }
  var dst = new File(
    dstFolder.fsName + "/" + src.name
  );

  if (!src.copy(dst.fsName)) {
    throw new Error(
        "Copy failed: " + src.fsName
    );
  }
  // app.project.closeDocument();
  app.openDocument(dst.fsName);
  for(var i=0; i<app.projects.numProjects; i++) {
    if(i!=0){
        var project = app.projects[i];
        project.closeDocument(0, 0);
    }
  }
}



function performMovExport(projectname, eprpath, outpath, inpointframe, outpointframe) {
  var eprpath = "Z:\\TD\\workplace\\huiwentong\\EditAuto\\Presets\\editauto.epr";
  $.writeln("PRL MOV Export: project=" + projectname + " output=" + outpath);
  $.writeln("PRL MOV Export: epr=" + eprpath);


  if (!fileExists(projectname)) {
    $.writeln("Error: Project file not found: " + projectname);
    return { status: "error", message: "Project file not found: " + projectname };
  }

  try {
    if (app.project && app.project.isDirty) {
      try { app.project.save(); } catch (e) {
        $.writeln("Warning: Failed to save project before export: " + e.toString());
        alert("Warning: Failed to save project before export: " + e.toString());
      }
    }



    open_new_file(projectname);
    // $.writeln("Opened project: " + String(doc));
    var seq = app.project.activeSequence;
    if (!seq) {
      $.writeln("Error: No sequence found in project");
      return { status: "error", message: "No sequence found in project" };
    }
    $.writeln("Active sequence: " + seq.name + " fps=" + seq.timebase);

    setInOutPoints(seq, inpointframe, outpointframe);
    
    app.encoder.launchEncoder()
    app.encoder.encodeSequence(seq, outpath, eprpath, 1);
    app.encoder.startBatch()

    $.writeln("MOV encode queued: " + outpath);
    encodeResult = "Project opened, manual export may be needed";
    return {
      status: "encoding",
      message: encodeResult,
      data: {
        projectPath: projectname,
        outputPath: outpath,
        sequenceName: seq.name || "",
        inpointframe: inpointframe,
        outpointframe: outpointframe
      }
    };

  } catch (e) {
    $.writeln("MOV Export error: " + e.toString());
    return { status: "error", message: "MOV export failed: " + e.toString() };
  }
}

/**
 * Called from CEP panel when executing a mov-type job.
 * @param {string} jsonPayload – JSON.stringify({projectname, eprpath, outpath, inpointframe, outpointframe})
 * @returns {string} JSON with status "encoding" or "error"
 */
function handleExportMovRequest(jsonPayload) {
  try {
    // alert("start handle export requests!");
    var data = JSON.parse(jsonPayload);
    var result = performMovExport(
      data.projectname || "",
      data.eprpath || "",
      data.outpath || "",
      data.inpointframe,
      data.outpointframe
    );
    return JSON.stringify(result);
  } catch (e) {
    var errorMsg = e.toString();

    if (e.line) {
      errorMsg += " (line: " + e.line + ")";
    }

    if (e.fileName) {
      errorMsg += " file: " + e.fileName;
    }

    $.writeln(errorMsg);

    return JSON.stringify({
      status: "error",
      message: errorMsg
    });
  }
  
}

// ---------------------------------------------------------------------------
// Node.js Server lifecycle — called from CEP panel
// ---------------------------------------------------------------------------

// function launchNodeServer(port, scriptPath) {
//   port = Number(port) || 8234;
//   scriptPath = String(scriptPath || "");
//   if (!fileExists(scriptPath)) {
//     return JSON.stringify({ status: "error", message: "bridge.js not found at: " + scriptPath });
//   }

//   try {
//     var cmd = 'cmd.exe /c "set PRL_HTTP_PORT=' + port;
//     var result = System.callSystem(cmd);
//     return JSON.stringify({ status: "ok", message: "Node server launch command executed", output: result || "" });
//   } catch (e) {
//     return JSON.stringify({ status: "error", message: "Failed to launch node server: " + e.toString() });
//   }
// }

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------
$.writeln("==========================================");
$.writeln("PRL Server Plugin (ExtendScript) loaded at " + new Date());
$.writeln("Premiere Pro version: " + (app.version || "unknown"));
$.writeln("Server part handled by Node.js (server/bridge.js)");
$.writeln("==========================================");


// var test = {
//   "projectname":"C:/Users/huiwentong/Documents/Adobe/Premiere Pro/23.0/s03.editting.v004.prproj",
//   "eprpath":"Z:/TD/workplace/huiwentong/EditAuto/Presets/editauto.epr",
//   "outpath":"C:/Users/huiwentong/Desktop/temp_submit/test.mp4",
//   "inpointframe":"10",
//   "outpointframe":"100"
// };

// handleExportMovRequest(JSON.stringify(test));