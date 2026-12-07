<template>
  <div id="tab-ping-tasks" class="tab-content" :class="{ active: activeTab === 'pingTasks' }">
    <div class="ping-tasks-toolbar">
      <div class="ping-view-segmented" role="tablist">
        <button
          type="button"
          class="ping-view-btn"
          :class="{ active: viewMode === 'tasks' }"
          @click="viewMode = 'tasks'"
        >
          <ListChecks :size="14" />
          <span>{{ trans.pingViewByTask }}</span>
        </button>
        <button
          type="button"
          class="ping-view-btn"
          :class="{ active: viewMode === 'servers' }"
          @click="viewMode = 'servers'"
        >
          <Server :size="14" />
          <span>{{ trans.pingViewByServer }}</span>
        </button>
      </div>

      <div class="ping-toolbar-meta">
        <span class="ping-slot-summary">{{ activeTaskCount }} / 8 {{ trans.pingActiveSlots }}</span>
        <HelpTooltip :text="trans.pingTasksTip" />
      </div>
    </div>

    <!-- View 1: By Task (Komari Task Cards) -->
    <div v-if="viewMode === 'tasks'" class="ping-task-grid">
      <div
        v-for="task in taskList"
        :key="task.slot"
        class="ping-task-card"
        :class="{ 'is-configured': task.configured }"
      >
        <div class="ping-task-card-head">
          <div class="ping-task-title-row">
            <span class="ping-task-dot" :class="{ 'is-active': task.configured && task.assignedServers.length > 0 }"></span>
            <span class="ping-task-name">{{ task.name }}</span>
            <span class="ping-slot-badge">#{{ task.index + 1 }}</span>
          </div>
          <button
            type="button"
            class="btn btn-sm"
            @click="openTaskModal(task)"
          >
            <SlidersHorizontal :size="13" />
            <span>{{ trans.configure }}</span>
          </button>
        </div>

        <div class="ping-task-target">
          <Radio :size="13" class="ping-target-icon" />
          <code v-if="task.target" class="ping-target-value">{{ task.target }}</code>
          <span v-else class="ping-target-empty">{{ trans.pingTargetUnset }}</span>
        </div>

        <div class="ping-task-servers">
          <span v-if="!task.configured" class="ping-empty-assign">{{ trans.pingAssignHint }}</span>
          <template v-else-if="task.assignedServers.length === 0">
            <span class="ping-empty-assign">{{ trans.pingNoServersAssigned }}</span>
          </template>
          <template v-else>
            <span
              v-for="srv in task.assignedServers.slice(0, 5)"
              :key="srv.id"
              class="ping-server-chip"
            >
              <span class="ping-chip-dot" :class="srv.is_online ? 'is-online' : 'is-offline'"></span>
              {{ srv.name }}
            </span>
            <span v-if="task.assignedServers.length > 5" class="ping-server-chip is-more">
              +{{ task.assignedServers.length - 5 }}
            </span>
          </template>
        </div>
      </div>
    </div>

    <!-- View 2: By Server (Komari Node Matrix) -->
    <div v-else class="table-wrapper">
      <table class="terminal-table">
        <thead>
          <tr>
            <th>{{ trans.hostname }}</th>
            <th>{{ trans.group }}</th>
            <th>{{ trans.pingMode }}</th>
            <th>{{ trans.pingAssignedTasks }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="servers.length === 0">
            <td colspan="4" class="empty-state">
              <div class="empty-state-inner">
                <Server :size="24" class="empty-state-icon" />
                <span>{{ trans.noServers }}</span>
              </div>
            </td>
          </tr>
          <tr v-for="server in servers" :key="server.id">
            <td>
              <div class="server-info">
                <span class="ping-chip-dot" :class="server.is_online ? 'is-online' : 'is-offline'"></span>
                <span class="font-medium">{{ server.name }}</span>
              </div>
            </td>
            <td>{{ server.server_group || trans.default }}</td>
            <td>
              <div class="ping-mode-switch">
                <button
                  type="button"
                  class="ping-mode-btn"
                  :class="{ active: (server.ping_mode || 'tcp') === 'tcp' }"
                  :disabled="busyKey === `mode:${server.id}`"
                  @click="setServerPingMode(server, 'tcp')"
                >TCP</button>
                <button
                  type="button"
                  class="ping-mode-btn"
                  :class="{ active: server.ping_mode === 'icmp' }"
                  :disabled="busyKey === `mode:${server.id}`"
                  @click="setServerPingMode(server, 'icmp')"
                >ICMP</button>
              </div>
            </td>
            <td>
              <div class="ping-matrix-chips">
                <span v-if="configuredTasks.length === 0" class="ping-empty-assign">{{ trans.pingNoConfiguredTasks }}</span>
                <button
                  v-for="task in configuredTasks"
                  :key="task.slot"
                  type="button"
                  class="ping-toggle-chip"
                  :class="{ active: isServerAssigned(server, task.slot) }"
                  :disabled="busyKey === `${server.id}:${task.slot}`"
                  @click="toggleServerSlot(server, task.slot)"
                >
                  <Check v-if="isServerAssigned(server, task.slot)" :size="12" />
                  <span>{{ task.name }}</span>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Komari-style Task Edit & Server Assignment Modal -->
    <div v-if="editingTask" class="modal-overlay active" @click.self="closeTaskModal">
      <div class="modal-dialog ping-task-modal">
        <div class="modal-header">
          <div class="modal-title">{{ trans.pingEditTask }} · #{{ editingTask.index + 1 }}</div>
          <button class="modal-close" @click="closeTaskModal" :disabled="saving">✕</button>
        </div>

        <div class="form-row">
          <div class="form-group flex-1">
            <label class="form-label">{{ trans.pingTaskName }}</label>
            <input
              v-model.trim="taskForm.name"
              type="text"
              class="form-input"
              maxlength="32"
              :placeholder="editingTask.defaultName"
            >
          </div>
          <div class="form-group" style="flex: 1.6;">
            <label class="form-label">
              {{ trans.pingTaskTarget }}
              <HelpTooltip :text="trans.pingTaskTargetTip" />
            </label>
            <input
              v-model.trim="taskForm.target"
              type="text"
              class="form-input"
              :class="{ 'input-invalid': targetError }"
              placeholder="host[:port] / [IPv6]:port"
            >
            <p v-if="targetError" class="text-red text-sm mt-1">{{ targetError }}</p>
          </div>
        </div>

        <div class="ping-assign-section">
          <div class="ping-assign-header">
            <span class="form-label" style="margin: 0;">
              {{ trans.pingAssignServers }}
              <span class="ping-assign-count">{{ taskForm.serverIds.length }} / {{ servers.length }}</span>
            </span>
            <div class="ping-assign-actions">
              <button type="button" class="btn btn-sm" @click="selectAllServers">{{ trans.selectAll }}</button>
              <button type="button" class="btn btn-sm" @click="clearAllServers">{{ trans.clearAll }}</button>
            </div>
          </div>

          <div v-if="groupNames.length > 1" class="ping-group-pills">
            <button
              v-for="group in groupNames"
              :key="group"
              type="button"
              class="ping-group-pill"
              :class="{ active: isGroupFullySelected(group) }"
              @click="toggleGroupSelection(group)"
            >
              {{ group }}
            </button>
          </div>

          <div class="ping-search-wrap">
            <Search :size="14" class="ping-search-icon" />
            <input
              v-model.trim="serverSearch"
              type="text"
              class="form-input ping-search-input"
              :placeholder="trans.pingSearchServer"
            >
          </div>

          <div class="ping-server-picker">
            <div v-if="filteredServers.length === 0" class="ping-empty-assign" style="padding: 16px; text-align: center;">
              {{ trans.noServers }}
            </div>
            <label
              v-for="srv in filteredServers"
              :key="srv.id"
              class="ping-picker-item"
              :class="{ selected: taskForm.serverIds.includes(srv.id) }"
            >
              <input
                type="checkbox"
                :value="srv.id"
                v-model="taskForm.serverIds"
              >
              <span class="ping-chip-dot" :class="srv.is_online ? 'is-online' : 'is-offline'"></span>
              <span class="ping-picker-name">{{ srv.name }}</span>
              <span class="ping-picker-group">{{ srv.server_group || trans.default }}</span>
            </label>
          </div>
        </div>

        <div class="modal-footer flex-justify-between">
          <button
            v-if="editingTask.configured"
            type="button"
            class="btn btn-red"
            :disabled="saving"
            @click="clearTaskTarget"
          >
            <Trash2 :size="14" />
            <span>{{ trans.pingClearTask }}</span>
          </button>
          <div v-else></div>

          <div class="flex items-center gap-2">
            <button type="button" class="btn" :disabled="saving" @click="closeTaskModal">{{ trans.cancel }}</button>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="saving || !!targetError"
              @click="saveTask"
            >
              <Loader2 v-if="saving" :size="14" class="ui-spin" />
              <Check v-else :size="14" />
              <span>{{ saving ? trans.saving : trans.saveConfig }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref } from 'vue'
import { Check, ListChecks, Loader2, Radio, Search, Server, SlidersHorizontal, Trash2 } from '@lucide/vue'
import HelpTooltip from '../../../components/HelpTooltip.vue'
import { adminApi } from '../../../utils/api'
import { validatePingNode } from '../../../utils/pingNode.js'

const SLOTS = [
  { slot: 'custom_ct', nameField: 'custom_ct_name', defaultName: '电信' },
  { slot: 'custom_cu', nameField: 'custom_cu_name', defaultName: '联通' },
  { slot: 'custom_cm', nameField: 'custom_cm_name', defaultName: '移动' },
  { slot: 'custom_bd', nameField: 'custom_bd_name', defaultName: 'BGP' },
  { slot: 'node_1', nameField: 'node_1_name', defaultName: 'Node 1' },
  { slot: 'node_2', nameField: 'node_2_name', defaultName: 'Node 2' },
  { slot: 'node_3', nameField: 'node_3_name', defaultName: 'Node 3' },
  { slot: 'node_4', nameField: 'node_4_name', defaultName: 'Node 4' }
]

const props = defineProps({
  trans: { type: Object, required: true },
  activeTab: { type: String, default: '' },
  servers: { type: Array, default: () => [] },
  settings: { type: Object, required: true },
  selectedApiIndex: { type: Number, default: 0 }
})

const emit = defineEmits(['updated', 'alert-message'])

const viewMode = ref('tasks')
const editingTask = ref(null)
const serverSearch = ref('')
const saving = ref(false)
const busyKey = ref('')

const taskForm = reactive({
  name: '',
  target: '',
  serverIds: []
})

const isServerAssigned = (server, slot) => {
  const val = String(server?.[slot] ?? '').trim()
  return val !== '0'
}

const taskList = computed(() =>
  SLOTS.map((item, index) => {
    const target = String(props.settings?.[item.slot] ?? '').trim()
    const name = String(props.settings?.[item.nameField] ?? '').trim() || item.defaultName
    const configured = Boolean(target && target !== '0')
    const assignedServers = configured
      ? props.servers.filter(srv => isServerAssigned(srv, item.slot))
      : []
    return {
      ...item,
      index,
      name,
      target: configured ? target : '',
      configured,
      assignedServers
    }
  })
)

const configuredTasks = computed(() => taskList.value.filter(t => t.configured))
const activeTaskCount = computed(() => configuredTasks.value.length)

const groupNames = computed(() => {
  const set = new Set()
  for (const srv of props.servers) {
    set.add(srv.server_group || props.trans.default || 'Default')
  }
  return Array.from(set)
})

const filteredServers = computed(() => {
  const kw = serverSearch.value.toLowerCase()
  if (!kw) return props.servers
  return props.servers.filter(srv =>
    String(srv.name || '').toLowerCase().includes(kw) ||
    String(srv.server_group || '').toLowerCase().includes(kw)
  )
})

const targetError = computed(() => {
  const val = String(taskForm.target || '').trim()
  if (!val) return ''
  const result = validatePingNode(val)
  return result.valid ? '' : (props.trans.invalidPingNodeFormat || 'Invalid host[:port]')
})

const openTaskModal = (task) => {
  editingTask.value = task
  serverSearch.value = ''
  taskForm.name = task.name
  taskForm.target = task.target
  taskForm.serverIds = task.configured
    ? task.assignedServers.map(s => s.id)
    : props.servers.map(s => s.id)
}

const closeTaskModal = () => {
  if (saving.value) return
  editingTask.value = null
}

const selectAllServers = () => {
  taskForm.serverIds = props.servers.map(s => s.id)
}

const clearAllServers = () => {
  taskForm.serverIds = []
}

const getGroupServerIds = (group) =>
  props.servers
    .filter(srv => (srv.server_group || props.trans.default || 'Default') === group)
    .map(srv => srv.id)

const isGroupFullySelected = (group) => {
  const ids = getGroupServerIds(group)
  return ids.length > 0 && ids.every(id => taskForm.serverIds.includes(id))
}

const toggleGroupSelection = (group) => {
  const ids = getGroupServerIds(group)
  if (isGroupFullySelected(group)) {
    taskForm.serverIds = taskForm.serverIds.filter(id => !ids.includes(id))
  } else {
    taskForm.serverIds = Array.from(new Set([...taskForm.serverIds, ...ids]))
  }
}

const saveTask = async () => {
  if (!editingTask.value || saving.value || targetError.value) return
  saving.value = true
  try {
    const result = await adminApi({
      action: 'save_ping_task',
      slot: editingTask.value.slot,
      name: taskForm.name || editingTask.value.defaultName,
      target: taskForm.target,
      server_ids: taskForm.target ? taskForm.serverIds : []
    }, props.selectedApiIndex)

    if (result.error) {
      emit('alert-message', props.trans[result.error] || result.error || props.trans.operationFailed)
      return
    }
    editingTask.value = null
    emit('updated')
  } catch (e) {
    emit('alert-message', e?.message || props.trans.operationFailed)
  } finally {
    saving.value = false
  }
}

const clearTaskTarget = async () => {
  taskForm.target = ''
  taskForm.serverIds = []
  await saveTask()
}

const toggleServerSlot = async (server, slot) => {
  const key = `${server.id}:${slot}`
  if (busyKey.value) return
  busyKey.value = key
  const nextEnabled = !isServerAssigned(server, slot)
  try {
    const result = await adminApi({
      action: 'toggle_server_ping_slot',
      server_id: server.id,
      slot,
      enabled: nextEnabled
    }, props.selectedApiIndex)
    if (result.error) {
      emit('alert-message', props.trans[result.error] || result.error || props.trans.operationFailed)
      return
    }
    emit('updated')
  } catch (e) {
    emit('alert-message', e?.message || props.trans.operationFailed)
  } finally {
    busyKey.value = ''
  }
}

const setServerPingMode = async (server, mode) => {
  if ((server.ping_mode || 'tcp') === mode || busyKey.value) return
  busyKey.value = `mode:${server.id}`
  try {
    const result = await adminApi({
      action: 'toggle_server_ping_slot',
      server_id: server.id,
      ping_mode: mode
    }, props.selectedApiIndex)
    if (result.error) {
      emit('alert-message', props.trans[result.error] || result.error || props.trans.operationFailed)
      return
    }
    emit('updated')
  } catch (e) {
    emit('alert-message', e?.message || props.trans.operationFailed)
  } finally {
    busyKey.value = ''
  }
}
</script>
