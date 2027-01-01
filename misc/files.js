import fs from "fs";
import {threadId} from "worker_threads";

const RENAME_ATTEMPTS = 5;

// if the computer turns off while writing, the old file is still there.
// overwrite: whether to write over the file if it can't be replaced, like a single file mounted in a container
export const writeFileAtomic = (filename, text, overwrite=false) => {
    const temporary = `${filename}.${process.pid}-${threadId}.tmp`; // each shard is a thread or program of its own
    fs.writeFileSync(temporary, text);
    for(let attempt = 1;; attempt++) {
        try {
            return fs.renameSync(temporary, filename);
        } catch(e) { // on Windows, it fails while another program, like an antivirus, is reading the file
            if(attempt < RENAME_ATTEMPTS) {
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
                continue;
            }
            if(overwrite) {
                console.warn(`${filename} can't be replaced (${e.code}), so it will be written directly`);
                fs.writeFileSync(filename, text); // if this fails, the text is still in the temporary file
            }
            fs.rmSync(temporary, {force: true});
            if(!overwrite) throw e;
            return;
        }
    }
}
