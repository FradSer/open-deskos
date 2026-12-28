package desk

import (
	"maps"
	"slices"

	"github.com/FradSer/open-deskos/runtime/shell/assets"
)

const uiHost = "shell-ui"

func pluginList() map[string]string {
	ids := map[string]string{"odk.status.clock": "Clock", "odk.status.connection": "Connection", "odk.status.peripherals": "Peripherals", "odk.status.gamepad": "Gamepad", "odk.status.pi-sessions": "Agent Sessions"}
	for _, p := range assets.Layout.Pages {
		if p.Plugin != "" {
			ids[p.Plugin] = p.Name
		}
		for _, w := range p.Widgets {
			ids[w.ID] = info(w.OpensApp).name
		}
	}
	for _, app := range apps {
		ids["odk.app."+app.id] = app.name
	}
	for _, theme := range themes {
		if theme.id != "system" {
			ids["odk.theme."+theme.id] = theme.name
		}
	}
	return ids
}

func (d *Desk) control(event string, request record) {
	reply := record{"requestId": request["requestId"]}
	plugins := pluginList()
	ids := slices.Sorted(maps.Keys(plugins))
	disabled := d.disabled.Peek()
	if event == "odk-plugin-runtime-request" {
		var list []record
		for _, id := range ids {
			state := "running"
			if disabled[id] {
				state = "disabled"
			}
			list = append(list, record{"enabled": !disabled[id], "state": state, "manifest": record{
				"schemaVersion": 1, "id": id, "version": "1.0.0", "name": plugins[id], "host": uiHost, "kind": "surface", "requires": []string{}, "provides": []string{}, "permissions": []string{},
			}})
		}
		reply["plugins"] = list
		d.send("odk-plugin-runtime-report", []any{reply}, nil)
		return
	}
	id, cmd := request.text("pluginId"), request.text("command")
	result := record{"ok": true, "scope": uiHost}
	switch {
	case cmd == "inventory":
		list := make([]record, len(ids))
		for i, key := range ids {
			list[i] = record{"pluginId": key, "host": uiHost}
		}
		result["plugins"] = list
	case plugins[id] == "":
		result = record{"ok": false, "error": "unknown-plugin"}
	case cmd != "enable" && cmd != "disable":
		result = record{"ok": false, "error": "invalid-command"}
	case d.app.Peek() != "" && id == "odk.app."+d.app.Peek() || d.pending != "" && id == "odk.app."+d.pending:
		result = record{"ok": false, "error": "lifecycle-failed"}
	default:
		next := maps.Clone(disabled)
		next[id] = cmd == "disable"
		d.disabled.Set(next)
		d.reconcile()
		d.publishGeometry()
		d.publishPage()
		result["pluginId"], result["enabled"], result["state"] = id, !next[id], "running"
		if next[id] {
			result["state"] = "disabled"
		}
	}
	reply["result"] = result
	d.send("odk-renderer-control-report", []any{reply}, nil)
}
