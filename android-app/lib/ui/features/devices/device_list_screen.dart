import 'package:flutter/material.dart';

import '../../../data/repositories/device_repository.dart';
import '../../core/widgets.dart';
import 'device_list_view_model.dart';

/// 设备列表页（A-05 五层 MVVM 的 View 层：StatelessWidget，只渲染不可变
/// State、经事件入口回传事件，严格单向数据流）。
/// 数据源是 Drift 流（经 ViewModel），网络只写库，绝不直喂 UI。
/// [onOpenDevice]：点设备行打开远程会话（第 2 轮 #2：main.dart 传入，
/// 在设备槽 WebView 里加载 `#session/<nodeId>`）；不传时行不可点。
class DeviceListScreen extends StatelessWidget {
  const DeviceListScreen({
    super.key,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: viewModel,
      builder: (context, _) {
        if (viewModel.loading) {
          return const Center(child: CircularProgressIndicator());
        }
        if (viewModel.error != null) {
          return QfErrorView(
            message: viewModel.error!,
            onRetry: () => viewModel.refresh(),
          );
        }
        final devices = viewModel.devices;
        // F-08：部分解析失败时明示未更新——列表（含空态）可能不是
        // 最新状态，不许静默冒充全量刷新成功。
        // 提示与内容共用滚动范围。短屏大字时，多行提示也不会占掉
        // 整个视口；空态的操作、旧设备行和下拉刷新都仍然可达。
        return RefreshIndicator(
          onRefresh: () => viewModel.refresh(),
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              if (viewModel.incomplete)
                const SliverToBoxAdapter(
                  child: QfOfflineBanner(
                    message: '部分设备信息未更新，显示的可能不是最新状态，请下拉刷新重试',
                  ),
                ),
              if (viewModel.pendingCount > 0)
                SliverToBoxAdapter(
                  child: QfOfflineBanner(message: '有 ${viewModel.pendingCount} 条改动待同步'),
                ),
              if (viewModel.refreshing)
                const SliverToBoxAdapter(
                  child: LinearProgressIndicator(minHeight: 2),
                ),
              if (devices.isEmpty)
                SliverFillRemaining(
                  hasScrollBody: false,
                  child: QfEmptyState(
                    title: '暂无设备',
                    hint: '登录后，你的设备会出现在这里。',
                    action: QfOutlinedButton(
                      label: '立即同步',
                      onPressed: () => viewModel.refresh(),
                    ),
                  ),
                )
              else
                SliverList.builder(
                  itemCount: devices.length,
                  itemBuilder: (context, i) => _DeviceRow(
                    device: devices[i],
                    viewModel: viewModel,
                    onOpenDevice: onOpenDevice,
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow({
    required this.device,
    required this.viewModel,
    this.onOpenDevice,
  });

  final DeviceInfo device;
  final DeviceListViewModel viewModel;
  final void Function(DeviceInfo device)? onOpenDevice;

  @override
  Widget build(BuildContext context) {
    final onTap = onOpenDevice == null ? null : () => onOpenDevice!(device);
    final detail = device.os.isEmpty ? device.nodeId : device.os;
    final status = QfStatusPill(
      status: device.online ? QfStatus.online : QfStatus.offline,
      label: device.online ? '在线' : '离线',
    );
    return LayoutBuilder(builder: (context, constraints) {
      final em = MediaQuery.textScalerOf(context).scale(16);
      // The pane width, not the display width, determines whether the
      // status can sit beside the name without squeezing it.
      final stacked = constraints.maxWidth < 18 * em;
      return ListTile(
        title: Text(device.name, softWrap: true),
        subtitle: stacked
            ? Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(detail, softWrap: true),
                  const SizedBox(height: 6),
                  status,
                ],
              )
            : Text(detail, softWrap: true),
        trailing: stacked ? null : status,
        onTap: onTap,
      );
    });
  }
}
