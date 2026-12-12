SET NAMES utf8mb4;
START TRANSACTION;
INSERT IGNORE INTO permissions (name, display_name, description, module) VALUES
('cinema_staff.view', 'Xem nhân viên của rạp', 'Tra cứu nhân viên thuộc rạp được phân công', 'cinema_staff'),
('cinema_staff.create', 'Thêm nhân viên của rạp', 'Tạo tài khoản nhân viên tại rạp được phân công', 'cinema_staff'),
('cinema_staff.import', 'Nhập danh sách nhân viên của rạp', 'Thêm nhân viên từ tệp cho rạp được phân công', 'cinema_staff'),
('cinema_staff.toggle_status', 'Đổi trạng thái nhân viên của rạp', 'Kích hoạt hoặc vô hiệu hóa nhân viên của riêng rạp được phân công', 'cinema_staff');
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code IN ('SYSTEM_MANAGER', 'SYSTEM_ADMIN') AND p.name IN ('cinema_staff.view', 'cinema_staff.create', 'cinema_staff.import', 'cinema_staff.toggle_status');
COMMIT;
