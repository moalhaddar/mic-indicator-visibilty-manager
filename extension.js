import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import GLib from 'gi://GLib'


/**
 * You may be looking at this and wondering why i'm not using GVC?
 * Multiple reasons:
 *  - It doesn't allow me to access the source outputs properties
 *  - The is_virtual function for MixerStream is not based on node.virtual property for 
 *  some reason
 * 
 * The easiest way i found was to call pactl from the cli and call it a day, i guess a 
 * dbus implementation is possible too, but i'm too lazy for that.
 */
function getSourceOutputsFromCLI() {
    let [success, stdout] = GLib.spawn_command_line_sync('env LANG=C pactl list source-outputs');
    if (!success) {
        throw new Error("Failed to call 'pactl' from cli. Is 'pactl' installed?")
        return [];
    }

    const output = new TextDecoder().decode(stdout);

    let sourceOutputs = [];
    let sections = output.split('Source Output #');

    // Skip first empty section
    sections.shift();

    for (let section of sections) {
        let lines = section.split('\n');
        let sourceOutput = {
            index: null,
            properties: {},
            volume: null,
            mute: null,
            source: null
        };

        sourceOutput.index = parseInt(lines[0].trim());

        let currentCategory = null;
        
        for (let line of lines) {
            line = line.trim();
            
            if (!line) continue;

            if (line.includes('Volume:')) {
                currentCategory = 'volume';
                sourceOutput.volume = line.split('Volume:')[1].trim();
                continue;
            }
            if (line.includes('Mute:')) {
                sourceOutput.mute = line.includes('yes');
                continue;
            }
            if (line.includes('Source:')) {
                sourceOutput.source = line.split('Source:')[1].trim();
                continue;
            }
            if (line === 'Properties:') {
                currentCategory = 'properties';
                continue;
            }

            if (currentCategory === 'properties' && line.includes(' = ')) {
                let [key, ...valueParts] = line.split(' = ');
                let value = valueParts.join(' = ').replace(/"/g, '');
                sourceOutput.properties[key.trim()] = value.trim();
            }
        }

        sourceOutputs.push(sourceOutput);
    }

    return sourceOutputs;
}


export default class MicIndicatorVisibilityManagerExtension extends Extension {
    settings;
    input;
    originalMaybeShowInput;
    _settingsSignalIds = [];

    enable() {
        this.settings = this.getSettings();
        const extensionSettings = this.settings;
        this.input = Main.panel.statusArea.quickSettings._volumeInput._input;

        this._settingsSignalIds = [
            this.settings.connect('changed::show-virtual-sources', () => this.input._maybeShowInput()),
            this.settings.connect('changed::skipped-apps', () => this.input._maybeShowInput()),
            this.settings.connect('changed::ignored-properties', () => this.input._maybeShowInput()),
        ];

        this.originalMaybeShowInput = this.input._maybeShowInput

        this.input._maybeShowInput = (function() {
            let showInput = false;
            if (this._stream) {
                const sourceOutputs = getSourceOutputsFromCLI()

                // Apply skipped-apps and ignored-properties filters (always active)
                const sourceOutputsFiltered = sourceOutputs
                    .filter(output => {
                        // Check skipped apps
                        if (extensionSettings.get_strv('skipped-apps')
                            .includes(output.properties['application.id'])) {
                            return false;
                        }

                        // Check ignored properties
                        const ignoredProps = extensionSettings.get_strv('ignored-properties');
                        for (const prop of ignoredProps) {
                            const [key, value] = prop.split(':');
                            if (output.properties[key] === value) {
                                return false;
                            }
                        }

                        return true;
                    });

                if (!extensionSettings.get_boolean('show-virtual-sources')) {
                    // Only hide the indicator if every remaining source output is virtual.
                    // If at least one non-virtual source is active (e.g. Discord alongside a
                    // virtual loopback device), the indicator should still be shown.
                    const nonVirtualOutputs = sourceOutputsFiltered
                        .filter(output => output.properties['node.virtual'] !== 'true');
                    showInput = nonVirtualOutputs.length > 0;
                } else {
                    showInput = sourceOutputsFiltered.length > 0;
                }
            }

            this._showInput = showInput;
            this._sync();
        }).bind(this.input);

        this.input._maybeShowInput();

        console.log("Enabled Mic Indicator")
    }

    disable() {
        for (const id of this._settingsSignalIds) {
            this.settings.disconnect(id);
        }
        this._settingsSignalIds = [];

        this.input._maybeShowInput = this.originalMaybeShowInput;
        this.input._maybeShowInput();

        console.log("Disabled Mic Indicator")
    }
}
